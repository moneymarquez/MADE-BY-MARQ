// Colour pairs from the approved iOS mockups (docs/design/tokens.css) that are
// below the WCAG AA 4.5:1 text ratio. Issue #85 says the mockup colours win, so
// these exact pairs are reported to the owner instead of being changed here.
// Every other axe rule still runs, and a contrast failure with any other pair
// (a new colour, a different background) still fails the test.
//
// fg / bg are the colours axe computes after blending, so a translucent token
// shows up as the solid colour it renders as on that background.
export const MOCKUP_LOW_CONTRAST: Record<string, string> = {
  '#85858b/#f2f2f7': '--ios-secondary rgba(60,60,67,.6) on --ios-bg (3.28:1)',
  '#8a8a8e/#ffffff': '--ios-secondary rgba(60,60,67,.6) on --ios-card (3.43:1)',
  '#89898d/#fcfcfd': '--ios-secondary on the translucent top bar (3.39:1)',
  '#007aff/#ffffff': '--ios-blue #007AFF on --ios-card (4.01:1)',
  '#007aff/#f2f2f7': '--ios-blue #007AFF on --ios-bg (3.60:1)',
  '#ffffff/#34c759': 'white on --ios-green #34C759, the Call button (2.21:1)',
};

type Node = { target: string[]; any?: { data?: { fgColor?: string; bgColor?: string } }[] };
type Violation = { id: string; nodes: Node[] };

/** With mockup = true, drop only the documented mockup colour pairs from colour-contrast results. */
export function withoutMockupPairs(violations: Violation[], mockup: boolean) {
  return violations
    .map((v) => ({
      id: v.id,
      nodes: !mockup || v.id !== 'color-contrast' ? v.nodes : v.nodes.filter((n) => {
        const d = n.any?.[0]?.data;
        return !(d?.fgColor && d.bgColor && MOCKUP_LOW_CONTRAST[`${d.fgColor}/${d.bgColor}`]);
      }),
    }))
    .filter((v) => v.nodes.length > 0)
    .map((v) => ({ id: v.id, n: v.nodes.length, t: v.nodes.slice(0, 3).map((x) => x.target.join(' ')) }));
}
