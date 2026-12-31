import settingsApiRouter from "../routes/apis/settings-api-router";
import teamOwnerOrAdminValidator from "../middlewares/validators/team-owner-or-admin-validator";

interface Layer {
  route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: unknown }> };
}

const handlersOf = (method: string, path: string): unknown[] => {
  const layers = (settingsApiRouter as unknown as { stack: Layer[] }).stack;
  const layer = layers.find(item => item.route?.path === path && item.route.methods[method]);
  if (!layer?.route) throw new Error(`No route ${method} ${path}`);
  return layer.route.stack.map(item => item.handle);
};

describe("client portal branding routes", () => {
  it.each([
    ["put", "/client-portal"],
    ["post", "/client-portal/upload-logo"],
  ])("%s %s checks for Owner or Admin first", (method, path) => {
    expect(handlersOf(method, path)[0]).toBe(teamOwnerOrAdminValidator);
  });

  it("stays readable for account owners, whose portal preview shows the branding", () => {
    expect(handlersOf("get", "/client-portal")).not.toContain(teamOwnerOrAdminValidator);
  });
});
