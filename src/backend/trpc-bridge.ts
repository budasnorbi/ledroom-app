/**
 * The renderer's tRPC calls arrive over IPC as a procedure name and its JSON
 * input (see src/frontend/main.tsx); this looks the procedure up on the caller
 * (flat: no sub-routers) and runs it.
 */
export function callProcedure(
  caller: object,
  payload: { procedureName: string; data: string }
): unknown {
  const procedure = (caller as Record<string, unknown>)[payload.procedureName];
  // answering `undefined` would reach the renderer as an empty result instead of an error
  if (typeof procedure !== "function") {
    throw new Error(`Unknown procedure "${payload.procedureName}"`);
  }
  // a call without input arrives as JSON `null`; optional inputs expect `undefined`
  return procedure(JSON.parse(payload.data) ?? undefined);
}
