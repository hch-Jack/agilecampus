"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

type ScrollRevealTag = "div" | "section" | "li" | "article";

/**
 * 轻量下滑内容浮现动画（Scroll Reveal）：
 * - 基于原生 IntersectionObserver，零第三方动画库依赖
 * - 仅触发一次（once），不重复闪烁
 * - 自动尊重 prefers-reduced-motion: reduce
 * - 已在首屏视口内或视口上方的元素直接显示，防止首屏白屏
 * - 单组阶梯延迟上限 240ms，避免拖沓
 */
export function ScrollReveal({
  children,
  className,
  delay = 0,
  as: Tag = "div",
  disabled = false,
}: {
  children: ReactNode;
  className?: string;
  /** 阶梯延迟（毫秒），上限 240ms */
  delay?: number;
  as?: ScrollRevealTag;
  /** 首屏上方内容或编辑态传 true，直接可见不等待触发 */
  disabled?: boolean;
}) {
  const ref = useRef<HTMLElement | null>(null);
  const [visible, setVisible] = useState(disabled);

  useEffect(() => {
    if (disabled || visible) return;
    const el = ref.current;
    if (!el) return;

    if (
      typeof window === "undefined" ||
      typeof IntersectionObserver === "undefined" ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      const raf = requestAnimationFrame(() => setVisible(true));
      return () => cancelAnimationFrame(raf);
    }

    // 已在当前视口内或视口上方：立即浮现，防止首屏或快速定位时白屏
    const rect = el.getBoundingClientRect();
    if (rect.top < window.innerHeight * 0.96) {
      const raf = requestAnimationFrame(() => setVisible(true));
      return () => cancelAnimationFrame(raf);
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting || entry.boundingClientRect.top < window.innerHeight) {
            setVisible(true);
            observer.disconnect();
            break;
          }
        }
      },
      {
        threshold: 0.05,
        rootMargin: "0px 0px -24px 0px",
      },
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [disabled, visible]);

  const clampedDelay = Math.max(0, Math.min(delay, 240));
  const style =
    !disabled && clampedDelay > 0
      ? ({ "--reveal-delay": `${clampedDelay}ms` } as CSSProperties)
      : undefined;

  const mergedClassName = disabled
    ? className
    : className
      ? `ac-scroll-reveal ${className}`
      : "ac-scroll-reveal";

  return (
    <Tag
      ref={ref as never}
      className={mergedClassName}
      data-reveal={visible ? "visible" : "pending"}
      style={style}
    >
      {children}
    </Tag>
  );
}
