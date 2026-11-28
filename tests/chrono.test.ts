import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ChronoVaultPage from "@/pages/ChronoVaultPage";
import {
  CHRONO_SYMBOLS,
  analyzeMicrostructure,
  chooseChronoWeapon,
  chronoDecimalsForPip,
  chronoDefaultPipFor,
  sanitizeChronoBarrier,
  staggeredAnchorRequest,
  staggeredTrapRequest,
  virtualProbeRequests,
} from "@/utils/chronoMath";

describe("Page 08 ChronoVaultPage SSR render & continuous multi-round readiness", () => {
  it("renders cleanly without TDZ or closure bugs", () => {
    const html = renderToStaticMarkup(
      createElement(ChronoVaultPage, {
        sessionRef: { current: null },
        connected: true,
        symbols: CHRONO_SYMBOLS.map((symbol) => ({
          symbol,
          name: symbol,
          pip: chronoDefaultPipFor(symbol),
          family: "continuous" as const,
        })),
        accounts: [{ id: "VRTC1001", currency: "USD", kind: "demo" as const, label: "Demo" }],
        accountId: "VRTC1001",
        accountKind: "demo",
        balance: 13.0,
        currency: "USD",
        onConnect: () => undefined,
        onAccountChange: () => undefined,
        onNotice: () => undefined,
        bindContractListener: () => undefined,
      }),
    );
    expect(html).toContain("Chrono-Vault");
    expect(html).toContain("Arm Vault");
  });

  it("formats barriers to exact symbol pip decimals (2 decimals on 1HZ*, 4 decimals on R_50) so Mode B never fails", () => {
    expect(chronoDefaultPipFor("1HZ75V")).toBe(0.01);
    expect(chronoDecimalsForPip(0.01)).toBe(2);
    expect(sanitizeChronoBarrier(0.825, 0.01, "+")).toBe("+0.83"); // Never 3 decimals on 1HZ75V!

    expect(chronoDefaultPipFor("R_50")).toBe(0.0001);
    expect(chronoDecimalsForPip(0.0001)).toBe(4);
    expect(sanitizeChronoBarrier(0.01456, 0.0001, "-")).toBe("-0.0146");
  });

  it("triggers Mode A and Mode B repeatedly across consecutive impulses", () => {
    const calm = Array.from({ length: 97 }, (_, i) => 1000 + (i % 2 === 0 ? 0.1 : -0.1));
    const impulse = [...calm, 1000.3, 1000.65, 1001.05];
    const sig = analyzeMicrostructure(impulse);
    const modeA = chooseChronoWeapon("asymmetric_corridor", sig);
    const modeB = chooseChronoWeapon("virtual_probe", sig);
    expect(modeA.weapon).toBe("STAGGERED ANCHOR");
    expect(modeB.weapon).toBe("VIRTUAL PROBE");
    expect(staggeredAnchorRequest("bullish").contractType).toBe("CALL");
    expect(staggeredTrapRequest("bullish").contractType).toBe("PUT");
    expect(virtualProbeRequests("bullish", "+0.80", "-0.70")).toHaveLength(2);
  });
});
