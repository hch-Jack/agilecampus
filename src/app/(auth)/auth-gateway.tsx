"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ParticleMorph } from "./particle-morph";
import { LoginPanel } from "./login/login-form";
import { RegisterPanel } from "./register/register-form";
import { GuestEntryButton } from "./guest-entry-button";
import "./auth.css";

export type AuthTab = "login" | "register";

/**
 * 登录门面页：两层极简架构
 * - 背景层：雾灰画布 + 巨型弱化英文底纹「Agile / Campus」
 * - 前景层：无边框粒子动画 + 居中品牌与「登录 / 注册」入口
 * 点击入口在当前页弹出浅色 Soft UI 卡片（登录 / 注册标签切换）。
 */
export function AuthGateway({ initialTab = "login" }: { initialTab?: AuthTab }) {
  // 注册成功会跳回 /login?registered=1：直接展开弹窗展示成功提示
  const registered = useSearchParams().get("registered");
  const [open, setOpen] = useState(initialTab === "register" || registered !== null);
  const [tab, setTab] = useState<AuthTab>(initialTab);
  const rootRef = useRef<HTMLDivElement>(null);
  const ctaRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);

  const close = useCallback(() => {
    setOpen(false);
    ctaRef.current?.focus({ preventScroll: true });
  }, []);

  // 背景巨字微视差：平滑阻尼更新 CSS 变量，与前景粒子形成反向双层景深
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (mq.matches) return;

    let tx = 0;
    let ty = 0;
    let cx = 0;
    let cy = 0;
    let raf = 0;

    const tick = () => {
      cx += (tx - cx) * 0.06;
      cy += (ty - cy) * 0.06;
      el.style.setProperty("--mx", cx.toFixed(4));
      el.style.setProperty("--my", cy.toFixed(4));
      if (Math.abs(tx - cx) > 0.001 || Math.abs(ty - cy) > 0.001) {
        raf = requestAnimationFrame(tick);
      } else {
        raf = 0;
      }
    };

    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(tick);
    };

    const onMove = (e: MouseEvent) => {
      tx = (e.clientX / window.innerWidth - 0.5) * 2;
      ty = (e.clientY / window.innerHeight - 0.5) * 2;
      schedule();
    };
    const onLeave = () => {
      tx = 0;
      ty = 0;
      schedule();
    };

    window.addEventListener("mousemove", onMove, { passive: true });
    document.addEventListener("mouseleave", onLeave);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      window.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseleave", onLeave);
    };
  }, []);

  // 弹窗打开：Esc 关闭 + 聚焦首个输入框
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    const timer = window.setTimeout(() => {
      dialogRef.current
        ?.querySelector<HTMLElement>(".panel input, .panel select")
        ?.focus({ preventScroll: true });
    }, 80);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.clearTimeout(timer);
    };
  }, [open, tab, close]);

  return (
    <div ref={rootRef} className="auth" data-modal={open ? "open" : "closed"}>
      {/* —— 背景层：多色低饱和漫射柔光 + 巨型弱化英文底纹 —— */}
      <div className="gate-glow gate-glow-tl" aria-hidden="true" />
      <div className="gate-glow gate-glow-br" aria-hidden="true" />
      <span className="gate-word gate-word-agile" aria-hidden="true">
        <span className="gate-word-inner">Agile</span>
      </span>
      <span className="gate-word gate-word-campus" aria-hidden="true">
        <span className="gate-word-inner">Campus</span>
      </span>

      {/* —— 前景层：无边框粒子动画 —— */}
      <ParticleMorph />

      {/* —— 左上角品牌锚点（对齐工作台顶栏 Soft UI 徽标） —— */}
      <header className="gate-brand" aria-hidden={open}>
        <span className="ac-brand-mark gate-brand-mark" aria-hidden="true">
          A
        </span>
        <span className="ac-brand-word gate-brand-word">AgileCampus</span>
      </header>

      {/* —— 前景层：居中品牌与入口 —— */}
      <main className="gate" aria-hidden={open}>
        <div className="gate-hero">
          <div className="gate-halo" aria-hidden="true" />
          <h1 className="gate-title">敏捷校园</h1>
          <p className="gate-slogan">Agility, made serene.</p>
          <p className="gate-slogan-cn">让校园团队的每一次协作，从容而优雅。</p>
        </div>
        <div className="gate-actions">
          <button
            ref={ctaRef}
            type="button"
            className="gate-cta"
            onClick={() => setOpen(true)}
            aria-haspopup="dialog"
            tabIndex={open ? -1 : 0}
          >
            登录 / 注册
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 12h14M13 6l6 6-6 6" />
            </svg>
          </button>
          <GuestEntryButton variant="hero" disabled={open} />
        </div>
      </main>

      {/* —— 底部极细特性锚点 —— */}
      <footer className="gate-features" aria-hidden={open}>
        <span>看板流转</span>
        <span className="gate-dot" aria-hidden="true">·</span>
        <span>甘特排期</span>
        <span className="gate-dot" aria-hidden="true">·</span>
        <span>AI 协同</span>
        <span className="gate-dot" aria-hidden="true">·</span>
        <span>云端共创</span>
      </footer>

      {/* —— 登录 / 注册弹窗 —— */}
      <div className="gate-modal" data-open={open ? "true" : "false"} inert={!open}>
        <div className="gate-backdrop" onClick={close} aria-hidden="true" />
        <div
          ref={dialogRef}
          className="gate-card"
          role="dialog"
          aria-modal="true"
          aria-label={tab === "login" ? "登录" : "注册"}
        >
          <div className="gate-card-head">
            <div className="gate-tabs" role="tablist" aria-label="登录或注册">
              <span className="gate-tab-ind" data-tab={tab} aria-hidden="true" />
              <button
                type="button"
                role="tab"
                className="gate-tab"
                aria-selected={tab === "login"}
                onClick={() => setTab("login")}
              >
                登录
              </button>
              <button
                type="button"
                role="tab"
                className="gate-tab"
                aria-selected={tab === "register"}
                onClick={() => setTab("register")}
              >
                注册
              </button>
            </div>
            <button type="button" className="gate-close" onClick={close} aria-label="关闭">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>

          <div className="gate-panel" key={tab} role="tabpanel">
            {tab === "login" ? (
              <LoginPanel onSwitch={() => setTab("register")} />
            ) : (
              <RegisterPanel onSwitch={() => setTab("login")} />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
