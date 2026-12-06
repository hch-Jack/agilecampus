import { Suspense } from "react";
import { AuthGateway } from "../auth-gateway";

export default function LoginPage() {
  return (
    <Suspense>
      <AuthGateway initialTab="login" />
    </Suspense>
  );
}
