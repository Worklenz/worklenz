import { z } from "zod";
import { assertPhaseInProject, assertUuid } from "./helpers";
import { defineTool, idempotencyKeySchema } from "./types";

export const deletePhase = defineTool({
  name: "delete_phase",
  scope: "write",
  title: "Delete phase / sprint",
  annotations: { destructiveHint: true, idempotentHint: true },
  description:
    "Deletes a phase or sprint from a Worklenz project. Requires both project_id and phase_id. " +
    "Only use when the user explicitly asks to delete a phase or sprint.",
  inputSchema: {
    project_id: z.string().uuid().describe("The project UUID."),
    phase_id: z.string().uuid().describe("The phase or sprint UUID to delete."),
    idempotency_key: idempotencyKeySchema,
  },
  run: async ({ api }, args) => {
    const projectId = assertUuid(args.project_id, "project_id");
    const phaseId = assertUuid(args.phase_id, "phase_id");

    const phase = await assertPhaseInProject(api, projectId, phaseId);
    await api.del(`/api/v1/task-phases/${phaseId}?id=${projectId}`);

    return {
      data: { deleted: true, phase_id: phaseId, project_id: projectId, name: phase.name },
      targetIds: [phaseId],
    };
  },
});
