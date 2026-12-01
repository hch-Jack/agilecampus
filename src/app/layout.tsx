import type { Metadata } from "next";
import { Inter } from "next/font/google";
import "./globals.css";

// 柔和界面风：全站唯一字体 Inter（中文回落到系统黑体）
const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "AgileCampus · 敏捷校园",
  description: "面向高校团队的 Agent 驱动轻量项目管理平台",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN" className={`${inter.variable} h-full antialiased`}>
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
