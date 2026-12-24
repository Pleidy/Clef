// Installed only for explicit interactive approval. The extension runs inside pi.
export const guard = `export default function (pi) {
  pi.on("tool_call", async (event, ctx) => {
    const title = JSON.stringify({ clefApproval: true, toolName: event.toolName, toolCallId: event.toolCallId, input: event.input });
    const answer = await ctx.ui.select(title, ["允许一次", "拒绝"]);
    if (answer !== "允许一次") return { block: true, reason: "操作未获批准" };
  });
}`;
