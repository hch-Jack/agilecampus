import { Suspense } from "react";
import { AuthGateway } from "../auth-gateway";

// 直接访问 /register：封面页默认展开弹窗并定位到「注册」标签
export default function RegisterPage() {
  return (
    <Suspense>
      <AuthGateway initialTab="register" />
    </Suspense>
  );
}
