import type { FastifyInstance } from "fastify";
import { createInternalStaffSchema, archiveInternalStaffSchema, identifierSchema, internalStaffDirectoryQuerySchema, resetInternalStaffCredentialSchema, updateInternalStaffSchema } from "@hometown/api-contracts";
import { requireActor } from "../modules/auth/auth.js";
import type { StaffService } from "../modules/auth/staff-service.js";

export interface StaffRouteDependencies {
  staffService: StaffService;
}

export function registerStaffRoutes(
  app: FastifyInstance,
  dependencies: StaffRouteDependencies,
): void {
  const { staffService } = dependencies;
  const staffView = (value: Awaited<ReturnType<typeof staffService.get>>) => ({
    ...value,
    phone: `${value.phone.slice(0, 3)}****${value.phone.slice(-4)}`,
  });
  app.get("/api/v1/admin/staff", async (request) => {
    requireActor(request, ["SUPER_ADMIN"]);
    const { query } = internalStaffDirectoryQuerySchema.parse(request.query);
    return { data: (await staffService.list(query)).map(staffView) };
  });
  app.get("/api/v1/admin/staff/:id", async (request) => {
    requireActor(request, ["SUPER_ADMIN"]);
    return {
      data: staffView(
        await staffService.get(
          identifierSchema.parse((request.params as { id: string }).id),
        ),
      ),
    };
  });
  app.post("/api/v1/admin/staff", async (request, reply) => {
    const actor = requireActor(request, ["SUPER_ADMIN"]);
    const value = await staffService.create(
      createInternalStaffSchema.parse(request.body),
      actor,
      request.id,
    );
    return reply
      .status(201)
      .send({
        data: {
          staff: staffView(value.staff),
          temporaryPassword: value.temporaryPassword,
        },
      });
  });
  app.patch("/api/v1/admin/staff/:id", async (request) => {
    const actor = requireActor(request, ["SUPER_ADMIN"]);
    return {
      data: staffView(
        await staffService.update(
          identifierSchema.parse((request.params as { id: string }).id),
          updateInternalStaffSchema.parse(request.body),
          actor,
          request.id,
        ),
      ),
    };
  });
  app.post("/api/v1/admin/staff/:id/reset-password", async (request) => {
    const actor = requireActor(request, ["SUPER_ADMIN"]);
    const { reason } = resetInternalStaffCredentialSchema.parse(request.body);
    const value = await staffService.resetCredential(
      identifierSchema.parse((request.params as { id: string }).id),
      reason,
      actor,
      request.id,
    );
    return {
      data: {
        staff: staffView(value.staff),
        temporaryPassword: value.temporaryPassword,
      },
    };
  });
  app.delete("/api/v1/admin/staff/:id", async (request) => {
    const actor = requireActor(request, ["SUPER_ADMIN"]);
    const { reason } = archiveInternalStaffSchema.parse(request.body);
    return { data: await staffService.archiveSuspended(
      identifierSchema.parse((request.params as { id: string }).id),
      reason,
      actor,
      request.id,
    ) };
  });
}
