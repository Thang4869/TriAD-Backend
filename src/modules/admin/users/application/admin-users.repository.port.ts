import type { Role } from "@shared/types/roles";

export type AdminUserStatus = "ACTIVE" | "LOCKED" | "DELETED" | "ALL";

export interface AdminUserQuery {
  page: number;
  limit: number;
  search?: string;
  status: AdminUserStatus;
}

export interface AdminUserRecord {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  role: Role;
  isVerified: boolean;
  is2FAEnabled: boolean;
  isSuspended: boolean;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  _count: { orders: number; reviews: number };
}

export interface AdminUsersRepository {
  findPage(query: AdminUserQuery): Promise<{
    users: AdminUserRecord[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }>;
  findById(id: string): Promise<AdminUserRecord | null>;
  setSuspended(id: string, isSuspended: boolean): Promise<AdminUserRecord>;
  softDelete(id: string): Promise<AdminUserRecord>;
  restore(id: string): Promise<AdminUserRecord>;
  revokeSessions(id: string): Promise<{
    userId: string;
    revokedRefreshSessions: number;
  }>;
}
