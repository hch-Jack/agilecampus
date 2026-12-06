import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // 生产 Docker 镜像用 standalone 产物（.next/standalone + server.js），见 Dockerfile
  output: "standalone",
  // 把工作区根钉死在项目目录。不设的话 Next 会从项目目录一路往上找 lockfile，
  // 找到项目之外的任何一个（开发机上主目录里就有一个）就把那层当工作区根：
  // 于是 Turbopack 的主目录整个进入监视与解析范围、构建时刷 workspace root 警告，
  // 且 standalone 产物会按那个根铺进嵌套目录（启动器为此写过一段「摊平」逻辑）。
  // Docker / CI 里项目目录本来就是推断出来的根，所以这行不改那边任何行为。
  turbopack: {
    root: __dirname,
    // 附件按运行时路径（UPLOAD_DIR / standalone 的持久目录）读写，NFT 无法静态
    // 收敛到 data/ 子目录，会把整个项目标成 traced。这是设计如此（构建后仍要
    // 能读外部上传目录），只屏蔽这一条已知警告；其它 Turbopack 问题照常显示。
    ignoreIssue: [
      {
        path: /next\.config\.ts$/,
        title: /Encountered unexpected file in NFT list/,
      },
    ],
  },
  // 文档生成库自带动态 require（pptxgenjs 找 jszip、docx 找 xml 序列化），
  // 交给 Node 直接 require，别掺进 Turbopack 的打包图
  serverExternalPackages: ["docx", "pptxgenjs"],
  // PDF 的中文字体在运行时用 fs 读，不在模块图里；standalone 产物要显式带上这两份
  outputFileTracingIncludes: {
    "/api/chat": [
      "./node_modules/@embedpdf/fonts-sc/fonts/NotoSansHans-Regular.otf",
      "./node_modules/@embedpdf/fonts-sc/fonts/NotoSansHans-Bold.otf",
    ],
  },
  // 大文件上传走 route handler 流式写盘（上限 1GB，见 lib/file-limits.ts），
  // 不经过 server action；这里的 12mb 只兜底历史遗留的小文件 action。
  experimental: {
    serverActions: {
      bodySizeLimit: "12mb",
    },
    // Turbopack 构建缓存（Next 16 仍是实验项，默认关闭）。打开后第二次构建会复用
    // 上一次的编译结果，只重算变化过的模块——启动器的「同步源码 → 构建」是重复
    // 跑同一棵源码树，正是它最划算的场景。缓存落在 .next 里，启动器同步源码时
    // 本来就排除 .next，所以不会每轮被清掉。
    turbopackFileSystemCacheForBuild: true,
  },
  // 生产构建的类型检查用一份单独的 tsconfig：只查 src 与配置文件，不把 tests/
  // 的 125 个测试文件拖进每次构建。测试的类型仍由 IDE 与 `tsc --noEmit` 覆盖。
  typescript: {
    tsconfigPath: "tsconfig.build.json",
    // 启动器的「快速构建」开关会把它置为 1。默认关闭：类型错误应当拦住生产构建。
    // 打开后只是跳过这一步，不改产物；适合反复调界面、且本地已跑过 tsc 的场合。
    ignoreBuildErrors: process.env.AC_SKIP_TYPECHECK === "1",
  },
};

export default nextConfig;
