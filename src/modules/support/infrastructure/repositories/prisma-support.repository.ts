import prisma from "@core/database/prisma";
import type {
  SupportRepository,
  SupportRepositoryClient,
} from "@modules/support/application/ports/support.repository.port";

export class PrismaSupportRepository implements SupportRepository {
  constructor(readonly client: SupportRepositoryClient = prisma) {}
}
