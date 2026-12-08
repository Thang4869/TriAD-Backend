import type { PrismaClient } from "@prisma/client";

export type SupportRepositoryClient = Pick<
  PrismaClient,
  | "$transaction"
  | "supportTicket"
  | "supportTicketMessage"
  | "user"
  | "refreshToken"
>;

export interface SupportRepository {
  readonly client: SupportRepositoryClient;
}
