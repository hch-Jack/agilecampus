"use client";

import { useEffect, type ReactNode } from "react";

/**
 * 柔和界面风的全域背景层。
 *
 * 旧版是深空星空 + 彗星拖尾 + 自定义光标；柔和风把这套「暗、锐、快」的装饰
 * 全部收掉，只留下大面积、低饱和的彩色柔光，让白色卡片浮在雾灰画布上。
 */
export function ProjTheme({ children }: { children: ReactNode }) {
  useEffect(() => {
    document.body.classList.add("proj-soft");
    return () => document.body.classList.remove("proj-soft");
  }, []);

  return (
    <>
      <div className="proj-bg" aria-hidden />
      <div className="proj-blob b1" aria-hidden />
      <div className="proj-blob b2" aria-hidden />
      <div className="proj-blob b3" aria-hidden />
      {children}
    </>
  );
}
