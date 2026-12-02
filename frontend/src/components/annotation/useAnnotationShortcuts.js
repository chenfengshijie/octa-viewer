import { useEffect, useRef, useState } from 'react';

const MIN_BRUSH = 1;
const MAX_BRUSH = 60;

function isTypingTarget(el) {
  return (
    el instanceof HTMLElement &&
    (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
  );
}

/**
 * 标注工作台统一快捷键监听（使用 event.code，中文输入法开启状态下同样可靠）。
 * 同时返回按住 V（隐藏掩膜）与按住 Alt（套索/油漆桶反转擦除）的实时状态。
 */
export default function useAnnotationShortcuts({
  editing = false,
  tool = 'brush',
  onToolChange,
  brushSize = 16,
  onBrushSizeChange,
  classes = [],
  onSelectClass,
  onToggleEraseAll,
  onToggleBase,
  onUndo,
  onRedo,
  onSave,
  onPrevSlice,
  onNextSlice,
  enableMaskPeek = true,
}) {
  const [peekHide, setPeekHide] = useState(false);
  const [altHeld, setAltHeld] = useState(false);

  // 最新回调放进 ref，避免每次状态变化都重绑全局 window 监听器
  const cbRef = useRef({});
  cbRef.current = {
    editing,
    tool,
    onToolChange,
    brushSize,
    onBrushSizeChange,
    classes,
    onSelectClass,
    onToggleEraseAll,
    onToggleBase,
    onUndo,
    onRedo,
    onSave,
    onPrevSlice,
    onNextSlice,
    enableMaskPeek,
  };

  useEffect(() => {
    const handleKeyDown = event => {
      const c = cbRef.current;
      if (isTypingTarget(event.target)) return;

      const mod = event.ctrlKey || event.metaKey;

      // Alt 按住：套索 / 油漆桶反向擦除
      if (event.key === 'Alt' && c.editing) {
        setAltHeld(true);
        return;
      }

      // Ctrl/Cmd + S：保存
      if (mod && event.code === 'KeyS') {
        if (c.editing && c.onSave) {
          event.preventDefault();
          c.onSave();
        }
        return;
      }

      // Ctrl/Cmd + Z / Shift+Z / Y：撤销重做
      if (mod && event.code === 'KeyZ') {
        if (c.editing) {
          event.preventDefault();
          if (event.shiftKey) c.onRedo?.();
          else c.onUndo?.();
        }
        return;
      }
      if (mod && event.code === 'KeyY') {
        if (c.editing) {
          event.preventDefault();
          c.onRedo?.();
        }
        return;
      }

      // 其余快捷键在按下 Ctrl/Meta/Alt 时不触发
      if (mod || event.altKey) return;

      // V（按住）：临时隐藏掩膜对照原图（浏览态与编辑态均可用）
      if (event.code === 'KeyV' && c.enableMaskPeek && !event.shiftKey) {
        if (!event.repeat) setPeekHide(true);
        return;
      }

      // O：切换 OCTA <-> OCT 底图（浏览态与编辑态均可用）
      if (event.code === 'KeyO' && c.onToggleBase && !event.shiftKey) {
        event.preventDefault();
        c.onToggleBase();
        return;
      }

      // 切片步进：纯 ← / →（Shift+←/→ 留给 Task 页切样本）
      if (!event.shiftKey && event.code === 'ArrowLeft' && c.onPrevSlice) {
        event.preventDefault();
        c.onPrevSlice();
        return;
      }
      if (!event.shiftKey && event.code === 'ArrowRight' && c.onNextSlice) {
        event.preventDefault();
        c.onNextSlice();
        return;
      }

      if (!c.editing) return;

      // [ / ] 调笔刷大小（按住 Shift 步进 ±5）
      if (event.code === 'BracketLeft' || event.code === 'BracketRight') {
        event.preventDefault();
        const step = event.shiftKey ? 5 : 1;
        const delta = event.code === 'BracketLeft' ? -step : step;
        c.onBrushSizeChange?.(Math.min(MAX_BRUSH, Math.max(MIN_BRUSH, c.brushSize + delta)));
        return;
      }

      if (event.shiftKey) return;

      // 工具切换
      if (event.code === 'KeyB') {
        event.preventDefault();
        c.onToolChange?.('brush');
      } else if (event.code === 'KeyE') {
        event.preventDefault();
        c.onToolChange?.('eraser');
      } else if (event.code === 'KeyL') {
        event.preventDefault();
        c.onToolChange?.('lasso');
      } else if (event.code === 'KeyG') {
        event.preventDefault();
        c.onToolChange?.('bucket');
      } else if (event.code === 'KeyH') {
        event.preventDefault();
        c.onToolChange?.('pan');
      } else if (event.code === 'KeyX') {
        event.preventDefault();
        c.onToolChange?.(c.tool === 'eraser' ? 'brush' : 'eraser');
      } else if (event.code === 'KeyA' && c.classes.length > 1) {
        event.preventDefault();
        c.onToggleEraseAll?.();
      } else if (event.code.startsWith('Digit') && c.classes.length > 1) {
        const num = Number(event.code.slice(5));
        if (num >= 1 && num <= c.classes.length) {
          event.preventDefault();
          c.onSelectClass?.(c.classes[num - 1].key);
        }
      }
    };

    const handleKeyUp = event => {
      if (event.code === 'KeyV') setPeekHide(false);
      if (event.key === 'Alt') setAltHeld(false);
    };

    const clearHeld = () => {
      setPeekHide(false);
      setAltHeld(false);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', clearHeld);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', clearHeld);
    };
  }, []);

  return { peekHide, altHeld };
}
