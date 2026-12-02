"""Asset extraction from the OCTA-500 dataset into backend/data/.

Produces a self-contained bundle so the deployed app never needs the
original dataset. By default 6 eyes from the 6mm subset covering all disease
types; --all / --ids extract more (server deployment, parallel workers).

Run:  python -I prep_data.py                                # 6-eye demo (E:\\Datasets\\OCTA)
      python prep_data.py --dataset D --labels L --out O --all --workers 8
      python prep_data.py ... --bscans-zip "D.zip.%03d"     # B-scans read from a split zip
      python prep_data.py ... --skip-volume                 # projection-only bundle (no B-scans)
"""
import argparse
import io
import json
import multiprocessing as mp
import time
import traceback
import zipfile
from pathlib import Path

import h5py
import numpy as np
import openpyxl
import scipy.io as sio
from PIL import Image

DATASET = Path(r"E:\Datasets\OCTA\OCTA_6mm")
LABELS = Path(r"E:\Datasets\OCTA\Label")
OUT = Path(__file__).resolve().parent / "data"
BSCANS = None  # BscanSource；None = 用 DATASET/OCTA/<sid>/<n>.bmp
SKIP_VOLUME = False
FORCE = False

# enface 投影：文件名 -> (模态, 层段)。ILM_OPL / OPL_BM 是真实模型的输入协议所需（models/torch_models.py）
PROJECTIONS = {
    "proj_octa.png": ("OCTA", "FULL"),
    "proj_oct.png": ("OCT", "FULL"),
    "proj_octa_ilm_opl.png": ("OCTA", "ILM_OPL"),
    "proj_octa_opl_bm.png": ("OCTA", "OPL_BM"),
}


# ---------------------------------------------------------------- eye selection
def read_metadata():
    wb = openpyxl.load_workbook(DATASET / "Text labels.xlsx", read_only=True)
    ws = wb.active
    rows = []
    for r in ws.iter_rows(min_row=2, values_only=True):
        if isinstance(r[0], int):
            rows.append({"id": str(r[0]), "sex": r[1], "eye": r[2], "age": r[3], "disease": r[4]})
    return rows


def select_eyes(rows, per_class=(2, 2, 1, 1)):
    """2 NORMAL, 2 DR, 1 CNV, 1 OTHERS — first ids in file order."""
    want = dict(zip(("NORMAL", "DR", "CNV", "OTHERS"), per_class))
    got = {k: [] for k in want}
    for r in rows:
        d = r["disease"]
        if d in got and len(got[d]) < want[d]:
            got[d].append(r)
    picked = [r for k in ("NORMAL", "DR", "CNV", "OTHERS") for r in got[k]]
    return picked


# ---------------------------------------------------------------- helpers
def save_gray(arr, path):
    Image.fromarray(arr.astype(np.uint8)).save(path)


def ncc(a, b):
    a = a - a.mean(); b = b - b.mean()
    d = np.sqrt((a * a).sum() * (b * b).sum())
    return float((a * b).sum() / d) if d > 0 else 0.0


class SplitFile:
    """Read-only seekable view over the byte-wise parts of a split archive (x.zip.001, .002, ...)."""

    def __init__(self, parts):
        self.parts = [Path(p) for p in parts]
        self.sizes = [p.stat().st_size for p in self.parts]
        self.size = sum(self.sizes)
        self.pos = 0

    def tell(self):
        return self.pos

    def seek(self, offset, whence=0):
        self.pos = offset if whence == 0 else self.pos + offset if whence == 1 else self.size + offset
        return self.pos

    def read(self, n=-1):
        end = self.size if n < 0 else min(self.pos + n, self.size)
        chunks, pos, base = [], self.pos, 0
        for part, size in zip(self.parts, self.sizes):
            if pos >= end:
                break
            if pos < base + size:  # [pos, end) overlaps this part
                with part.open("rb") as f:
                    f.seek(pos - base)
                    data = f.read(min(end, base + size) - pos)
                chunks.append(data)
                pos += len(data)
            base += size
        self.pos = pos
        return b"".join(chunks)

    def seekable(self):
        return True


def expand_zip_parts(pattern):
    """'.../OCTA_6mm.zip.%03d' -> existing parts 001..N (stops at the first missing one)."""
    parts = []
    for i in range(1, 1000):
        p = Path(pattern % i)
        if not p.is_file():
            break
        parts.append(p)
    if not parts:
        raise SystemExit(f"no archive part matches {pattern!r}")
    return parts


class BscanSource:
    """OCTA B-scan reader: a folder of <sid>/<n>.bmp, or <prefix><sid>/<n>.bmp inside a split zip."""

    def __init__(self, folder=None, parts=None, prefix=""):
        self.folder, self.parts, self.prefix = folder, parts, prefix
        self._zip = None  # opened lazily, one handle per worker process

    def open(self, sid, n):
        """PIL image of B-scan n; pixels must be read before the next call."""
        if self.parts is None:
            return Image.open(self.folder / sid / f"{n}.bmp")
        if self._zip is None:
            self._zip = zipfile.ZipFile(SplitFile(self.parts))
        return Image.open(io.BytesIO(self._zip.read(f"{self.prefix}{sid}/{n}.bmp")))


OPS2 = {
    "id": lambda x: x,
    "f0": lambda x: x[::-1, :],
    "f1": lambda x: x[:, ::-1],
    "f01": lambda x: x[::-1, ::-1],
    "T": lambda x: x.T,
    "Tf0": lambda x: x.T[::-1, :],
    "Tf1": lambda x: x.T[:, ::-1],
    "Tf01": lambda x: x.T[::-1, ::-1],
}
ALIGN_OP = "f01"  # 6 眼聚合票选（FAZ 近中心团块，逐眼信号不可分辨，数据集约定统一）
OPS3 = {
    "id": lambda x: x,
    "f0": lambda x: np.flip(x, 0),
    "f1": lambda x: np.flip(x, 1),
    "f01": lambda x: np.flip(np.flip(x, 0), 1),
    "T": lambda x: x.transpose(1, 0, 2),
    "Tf0": lambda x: np.flip(x.transpose(1, 0, 2), 0),
    "Tf1": lambda x: np.flip(x.transpose(1, 0, 2), 1),
    "Tf01": lambda x: np.flip(np.flip(x.transpose(1, 0, 2), 1), 0),
}


def align_faz3d(label, proj_bmp):
    """Return label reoriented to the BMP volume frame (row=B-scan y, col=x, depth=640).

    proj_bmp: (400,400) enface projection of the OCTA BMP stack (row=y, col=x).
    """
    lab = np.asarray(label, dtype=np.uint8)
    if lab.shape[2] == 640:          # (x,y,z) as stored by h5py for 6mm eyes
        pass
    elif lab.shape[0] == 640:        # (z,y,x)
        lab = lab.transpose(2, 1, 0)
    else:
        raise ValueError(f"unexpected FAZlabel shape {lab.shape}")
    proj2 = lab.mean(axis=2).astype(np.float32)  # (x,y) enface
    pb = proj_bmp.astype(np.float32)
    best_name, score = "id", -2.0
    for name, op in OPS2.items():
        s = ncc(op(proj2), pb)
        if s > score:
            best_name, score = name, s
    return OPS3[best_name](lab), best_name, score


# ---------------------------------------------------------------- per-eye bundle
def index_entry(meta):
    return {"id": meta["id"], "disease": meta["disease"], "sex": meta["sex"], "eye": meta["eye"], "age": meta["age"]}


def bundle(meta):
    """Extract one eye; returns its index entry, or {"id", "error"} on failure. Never raises."""
    sid = meta["id"]
    sdir = OUT / "samples" / sid
    try:
        if (sdir / "meta.json").is_file() and not FORCE:
            return index_entry(meta)  # already extracted (resume)
        started = time.perf_counter()
        if not SKIP_VOLUME:
            (sdir / "vol").mkdir(parents=True, exist_ok=True)
            (sdir / "lab").mkdir(parents=True, exist_ok=True)

        # inputs: enface projections (FULL for display, ILM_OPL / OPL_BM for the real models)
        for name, (modality, slab) in PROJECTIONS.items():
            proj = np.array(Image.open(DATASET / "Projection Maps" / f"{modality}({slab})" / f"{sid}.bmp").convert("L"))
            save_gray(proj, sdir / name)

        # masks (binary 0/255)
        for cls in ("Artery", "Vein", "Capillary", "LargeVessel", "FAZ"):
            m = np.array(Image.open(LABELS / f"GT_{cls}" / f"{sid}.bmp").convert("L"))
            save_gray(m, sdir / f"mask_{cls.lower()}.png")

        # 5-class combined map (official baseline label format 0..4)
        cavf = np.array(Image.open(LABELS / "GT_CAVF" / f"{sid}.bmp").convert("L"))
        save_gray(cavf, sdir / "cavf.png")

        # layer boundaries
        layer = sio.loadmat(LABELS / "GT_Layers" / f"{sid}.mat")["Layer"]  # (6,400,400) uint16
        np.save(sdir / "layers.npy", layer.astype(np.uint16))

        if not SKIP_VOLUME:
            # volume: 400 OCTA B-scans as JPEG (+ representative B-scans for the layer task)
            for n in range(1, 401):
                img = np.array(BSCANS.open(sid, n).convert("L"))
                Image.fromarray(img).save(sdir / "vol" / f"{n:03d}.jpg", quality=85)
                if n in (1, 80, 160, 240, 320, 400):
                    Image.fromarray(img).save(sdir / f"bscan_{n:03d}.png")

            with h5py.File(LABELS / "GT_FAZ3D" / f"{sid}.mat", "r") as f:
                raw = f["FAZlabel"][:]  # ~102 MB uint8
            # FAZ 是近中心小团块，逐眼 NCC 无取向分辨力（实测 8 取向差 <0.03）；
            # 数据集导出约定统一，采用 6 眼聚合票选的固定取向 f01（翻转两轴）。
            lab3, op_name, score = OPS3[ALIGN_OP](np.asarray(raw, np.uint8)), ALIGN_OP, float("nan")
            del raw
            for n in range(400):
                sl = lab3[:, n, :].T  # -> (depth 640, x 400) matching BMP B-scan orientation
                save_gray(sl * 255, sdir / "lab" / f"{n + 1:03d}.png")

        volume = None if SKIP_VOLUME else {
            "n_slices": 400, "depth": 640, "width": 400, "faz3d_align": op_name, "align_ncc": round(score, 4),
        }
        (sdir / "meta.json").write_text(json.dumps(
            {**meta, "volume": volume}, ensure_ascii=False, indent=1), encoding="utf-8")
        entry = index_entry(meta)
        entry["seconds"] = round(time.perf_counter() - started, 1)
        return entry
    except Exception as exc:  # report, keep the other eyes going
        return {"id": sid, "error": f"{type(exc).__name__}: {exc}", "trace": traceback.format_exc()}


def _configure(cfg):
    """Set process-global paths (also used as the Pool initializer)."""
    global DATASET, LABELS, OUT, BSCANS, SKIP_VOLUME, FORCE
    DATASET, LABELS, OUT = cfg["dataset"], cfg["labels"], cfg["out"]
    BSCANS, SKIP_VOLUME, FORCE = cfg["bscans"], cfg["skip_volume"], cfg["force"]


def main():
    global DATASET, LABELS, OUT, BSCANS
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dataset", type=Path, default=DATASET,
                    help="OCTA-500 subset dir (Projection Maps/, OCTA/, Text labels.xlsx)")
    ap.add_argument("--labels", type=Path, default=LABELS, help="OCTA-500 Label dir")
    ap.add_argument("--out", type=Path, default=OUT, help="output data dir")
    ap.add_argument("--ids", help="comma-separated sample ids to extract")
    ap.add_argument("--all", action="store_true", help="every eye listed in Text labels.xlsx (default: 6-eye demo)")
    ap.add_argument("--bscans-zip", metavar="PATTERN",
                    help="split zip holding the B-scans, e.g. '.../OCTA_6mm.zip.%%03d' (%%03d expands to 001..N)")
    ap.add_argument("--zip-prefix", help="folder prefix inside the zip (default: <dataset dir name>/OCTA/)")
    ap.add_argument("--skip-volume", action="store_true",
                    help="projection-only bundle: no B-scans / FAZ3D slices (faz3d task unavailable)")
    ap.add_argument("--workers", type=int, default=1, help="parallel worker processes")
    ap.add_argument("--force", action="store_true", help="re-extract eyes whose samples/<id>/meta.json already exists")
    args = ap.parse_args()
    DATASET, LABELS, OUT = args.dataset, args.labels, args.out

    if args.bscans_zip:
        BSCANS = BscanSource(parts=expand_zip_parts(args.bscans_zip),
                             prefix=args.zip_prefix or f"{DATASET.name}/OCTA/")
    else:
        BSCANS = BscanSource(folder=DATASET / "OCTA")

    rows = read_metadata()
    if args.ids:
        wanted = {s.strip() for s in args.ids.split(",") if s.strip()}
        eyes = [r for r in rows if r["id"] in wanted]
    elif args.all:
        eyes = [r for r in rows if (DATASET / "Projection Maps" / "OCTA(FULL)" / f"{r['id']}.bmp").is_file()]
    else:
        eyes = select_eyes(rows)
    print(f"selected {len(eyes)} eyes -> {OUT}")

    cfg = {"dataset": DATASET, "labels": LABELS, "out": OUT, "bscans": BSCANS,
           "skip_volume": args.skip_volume, "force": args.force}
    results = []
    if args.workers > 1:
        with mp.Pool(args.workers, initializer=_configure, initargs=(cfg,)) as pool:
            for i, entry in enumerate(pool.imap(bundle, eyes), 1):
                results.append(entry)
                status = f"ERROR {entry['error']}" if "error" in entry else f"{entry.get('seconds', 0)}s"
                print(f"[{i}/{len(eyes)}] {entry['id']} {status}", flush=True)
    else:
        _configure(cfg)
        results = [bundle(m) for m in eyes]

    failed = [r for r in results if "error" in r]
    for r in failed:
        print(f"FAILED {r['id']}: {r['error']}\n{r['trace']}")
    index = [r for r in results if "error" not in r]
    index = [{k: v for k, v in r.items() if k != "seconds"} for r in index]
    (OUT / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding="utf-8")
    if not index:
        raise SystemExit("no eye extracted")

    # home page thumbnails (from the first sample)
    first = OUT / "samples" / index[0]["id"]
    thumbs = {
        "thumb_vessel.png": "proj_octa.png",
        "thumb_faz.png": "mask_faz.png",
        "thumb_layers.png": "bscan_160.png" if not args.skip_volume else "proj_octa.png",
        "thumb_faz3d.png": "proj_octa.png",
    }
    for dst, src in thumbs.items():
        Image.open(first / src).resize((220, 220)).save(OUT / dst)
    total = sum(f.stat().st_size for f in OUT.rglob("*") if f.is_file())
    print(f"bundle complete: {len(index)} eyes ({len(failed)} failed), {total / 1e6:.1f} MB")
    if failed:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
