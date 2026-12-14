import "next-auth";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      email?: string | null;
      name?: string | null;
      /** 体验账号到期时刻（毫秒时间戳）；正式账号为 null */
      guestExpiresAt?: number | null;
      isGuest?: boolean;
    };
  }
  interface User {
    guestExpiresAt?: number | null;
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    id?: string;
    guestExpiresAt?: number;
  }
}
