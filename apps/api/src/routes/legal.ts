import type { FastifyInstance } from "fastify";
import { z } from "zod";

const detailsSchema = z.object({
  name: z.string().min(1),
  address: z.string().min(1),
  privacyEmail: z.email(),
  supportEmail: z.email(),
  representative: z.string().optional(),
  registration: z.string().optional(),
});

export const operatorDetails = detailsSchema.safeParse({
  name: process.env.LEGAL_OPERATOR_NAME,
  address: process.env.LEGAL_OPERATOR_ADDRESS,
  privacyEmail: process.env.LEGAL_PRIVACY_EMAIL,
  supportEmail: process.env.LEGAL_SUPPORT_EMAIL,
  representative: process.env.LEGAL_OPERATOR_REPRESENTATIVE || undefined,
  registration: process.env.LEGAL_OPERATOR_REGISTER || undefined,
});

export async function legalRoutes(app: FastifyInstance): Promise<void> {
  app.get("/legal", async (_request, reply) => {
    return reply.header("Cache-Control", "no-store").send({
      operator: operatorDetails.success ? operatorDetails.data : null,
    });
  });
}
