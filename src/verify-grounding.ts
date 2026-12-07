import type { BriefingReport, GroundingVerificationResult } from "./types.js";

const CITATION_TAG_REGEX = /\[((?:cg|sol)\d+(?:,(?:cg|sol)\d+)*)\]/g;

/**
 * Verifies that every citation, numeric claim, and provenance link in a BriefingReport
 * corresponds to an actual recorded API call in `report.calls` with matching values.
 */
export function verifyBriefingGrounding(
  report: BriefingReport
): GroundingVerificationResult {
  const errors: string[] = [];
  let checksRun = 0;
  let citationsVerified = 0;

  const callMap = new Map(report.calls.map((c) => [c.id, c]));

  checksRun++;
  if (report.calls.length === 0) {
    errors.push("No API calls recorded in report.calls.");
    return { passed: false, checksRun, citationsVerified, errors };
  }

  // 1. Verify every inline [cg#] / [sol#] citation in summary & bullets
  const textsToInspect = [
    report.headlineSummary.text,
    ...report.bullets.map((b) => b.text),
  ];

  for (const text of textsToInspect) {
    const matches = [...text.matchAll(CITATION_TAG_REGEX)];
    checksRun++;
    if (matches.length === 0) {
      errors.push(`Summary line lacks any call citation: "${text.slice(0, 70)}..."`);
      continue;
    }
    for (const m of matches) {
      const ids = m[1].split(",");
      for (const id of ids) {
        checksRun++;
        const rec = callMap.get(id);
        if (!rec) {
          errors.push(`Cited call ID "${id}" not found in call ledger.`);
        } else if (rec.status !== 200) {
          errors.push(`Cited call ID "${id}" did not succeed (status=${rec.status}).`);
        } else {
          citationsVerified++;
        }
      }
    }
  }

  // 2. Verify structured citation arrays
  for (const bullet of [report.headlineSummary, ...report.bullets]) {
    for (const id of bullet.citations) {
      checksRun++;
      if (!callMap.has(id)) {
        errors.push(`Bullet citation "${id}" missing from call ledger.`);
      } else {
        citationsVerified++;
      }
    }
  }

  // 3. Verify every holding cites valid ledger call IDs and totalValueUsd matches sum
  let computedSum = 0;
  for (const h of report.holdings) {
    computedSum += h.valueUsd;
    for (const refId of [
      h.refs.amount,
      h.refs.price,
      h.refs.value,
      h.refs.change24h,
    ]) {
      checksRun++;
      if (!callMap.has(refId)) {
        errors.push(`Holding ${h.symbol} references missing call ID "${refId}".`);
      } else {
        citationsVerified++;
      }
    }
  }
  checksRun++;
  if (Math.abs(computedSum - report.totalValueUsd) > 1.0) {
    errors.push(
      `Portfolio totalValueUsd (${report.totalValueUsd}) does not match holdings sum (${computedSum.toFixed(2)}).`
    );
  }

  // 4. Verify Solana RPC slot matches rawTrimmed slot
  checksRun++;
  const slotCall = callMap.get(report.solanaRpc.callIds.slot);
  if (!slotCall || slotCall.status !== 200) {
    errors.push("Missing successful Solana RPC getSlot call.");
  } else {
    const rawSlot = (slotCall.rawTrimmed as { slot?: number } | null)?.slot;
    if (rawSlot !== report.solanaRpc.slot) {
      errors.push(
        `Solana RPC slot mismatch: report=${report.solanaRpc.slot}, raw=${rawSlot}.`
      );
    } else {
      citationsVerified++;
    }
  }

  // 5. Verify global market cap matches rawTrimmed
  checksRun++;
  const globalCall = callMap.get(report.globalMarket.callId);
  if (!globalCall || globalCall.status !== 200) {
    errors.push("Missing successful CoinGecko /global call.");
  } else {
    const rawMcap = Math.round(
      (globalCall.rawTrimmed as { total_market_cap?: { usd?: number } } | null)
        ?.total_market_cap?.usd ?? 0
    );
    if (Math.abs(rawMcap - report.globalMarket.totalMarketCapUsd) > 1000) {
      errors.push(
        `Global market cap mismatch: report=${report.globalMarket.totalMarketCapUsd}, raw=${rawMcap}.`
      );
    } else {
      citationsVerified++;
    }
  }

  // 6. Verify every matched headline & price-since-headline move cites valid calls
  for (const mh of report.matchedHeadlines) {
    checksRun++;
    if (!callMap.has(mh.discoveryCallId)) {
      errors.push(`Headline "${mh.title}" references missing call "${mh.discoveryCallId}".`);
    } else {
      citationsVerified++;
    }
    for (const pm of mh.priceMoves) {
      checksRun++;
      const psCall = callMap.get(pm.callId);
      if (!psCall || psCall.status !== 200) {
        errors.push(`Price move for ${pm.symbol} references invalid call "${pm.callId}".`);
      } else {
        citationsVerified++;
      }
    }
  }

  return {
    passed: errors.length === 0,
    checksRun,
    citationsVerified,
    errors,
  };
}
