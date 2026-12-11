// FC27 Ultimate Team Quantitative Market & Trading Analytics

const EA_TAX_RATE = 0.05;

const ITEM_SCORE_BY_OVR = {
  75: 90,
  76: 105,
  77: 120,
  78: 140,
  79: 160,
  80: 180,
  81: 230,
  82: 310,
  83: 410,
  84: 830,
  85: 2100,
  86: 3500,
  87: 5500,
  88: 8300,
  89: 11000,
  90: 14000,
  91: 18500,
  92: 24000,
  93: 32000,
  94: 45000,
  95: 65000
};

/**
 * Round coin price to valid EA FC Transfer Market step increments.
 */
function roundToEaStep(price) {
  const p = Math.max(200, Math.round(Number(price) || 0));
  if (p < 1000) return Math.round(p / 50) * 50;
  if (p < 10000) return Math.round(p / 100) * 100;
  if (p < 50000) return Math.round(p / 250) * 250;
  if (p < 100000) return Math.round(p / 500) * 500;
  if (p < 1000000) return Math.round(p / 1000) * 1000;
  return Math.round(p / 5000) * 5000;
}

/**
 * Estimate FC27 Streamlined SBC Item Score when not supplied directly by upstream.
 */
function estimateItemScore(rating, cardType = 'Gold', isHolo = false) {
  const ovr = Math.max(75, Math.min(95, Math.round(Number(rating) || 75)));
  const base = ITEM_SCORE_BY_OVR[ovr] || (ovr > 95 ? 80000 : 90);
  const ct = String(cardType || '').toLowerCase();
  let mult = 1;
  if (ct.includes('icon') || ct.includes('hero')) mult = 1.25;
  else if (ct.includes('totw') || ct.includes('promo') || ct.includes('special')) mult = 1.15;
  if (isHolo) mult *= 1.15;
  return Math.round(base * mult);
}

/**
 * Calculate EA 5% Transfer Market tax, net flip profit, ROI %, and break-even price.
 */
function calcNetFlip(buyPrice, sellPrice) {
  const buy = Math.max(0, Number(buyPrice) || 0);
  const sell = Math.max(0, Number(sellPrice) || 0);
  const tax = Math.round(sell * EA_TAX_RATE);
  const netRevenue = sell - tax;
  const netProfit = netRevenue - buy;
  const roiPct = buy > 0 ? Number(((netProfit / buy) * 100).toFixed(2)) : 0;
  const breakEven = buy > 0 ? roundToEaStep(Math.ceil(buy / (1 - EA_TAX_RATE))) : 0;
  return { buy, sell, tax, netRevenue, netProfit, roiPct, breakEven };
}

const TIMEFRAMES = {
  '30m': 30 * 60 * 1000,
  '4h': 4 * 60 * 60 * 1000,
  '12h': 12 * 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000
};

/**
 * Compute stock-market style indicators & flip trade score for a single player in a timeframe.
 */
function computeTradeMetrics(player, snapshots, timeframeKey = '24h', platform = 'console', now = Date.now()) {
  const windowMs = TIMEFRAMES[timeframeKey] || TIMEFRAMES['24h'];
  const cutoff = now - windowMs;
  const priceField = platform === 'pc' ? 'pc_bin' : 'console_bin';

  const currentPrice = Number(player[priceField] || player.console_bin || 0);
  const otherPrice = Number(player[platform === 'pc' ? 'console_bin' : 'pc_bin'] || currentPrice);

  const windowSnaps = (snapshots || [])
    .filter((s) => s.ts >= cutoff && Number(s[priceField]) > 0)
    .sort((a, b) => a.ts - b.ts);

  // Fallback to oldest available snapshot if window has <2 points
  const usable = windowSnaps.length >= 2
    ? windowSnaps
    : (snapshots || []).filter((s) => Number(s[priceField]) > 0).sort((a, b) => a.ts - b.ts);

  const prices = usable.map((s) => Number(s[priceField]));
  if (currentPrice > 0 && (prices.length === 0 || prices[prices.length - 1] !== currentPrice)) {
    prices.push(currentPrice);
  }

  const openPrice = prices[0] || currentPrice;
  const highPrice = prices.length ? Math.max(...prices) : currentPrice;
  const lowPrice = prices.length ? Math.min(...prices) : currentPrice;
  const avgPrice = prices.length
    ? Math.round(prices.reduce((acc, v) => acc + v, 0) / prices.length)
    : currentPrice;

  const changeCoins = currentPrice - openPrice;
  const changePct = openPrice > 0 ? Number(((changeCoins / openPrice) * 100).toFixed(2)) : 0;
  const volatilityPct = avgPrice > 0 ? Number((((highPrice - lowPrice) / avgPrice) * 100).toFixed(2)) : 0;
  const drawdownPct = highPrice > 0 ? Number((((currentPrice - highPrice) / highPrice) * 100).toFixed(2)) : 0;

  // Target flip sell: mean-reversion toward upper 75% of recent range or 1.07x if trending
  const meanReversionTarget = roundToEaStep(Math.max(
    avgPrice,
    lowPrice + (highPrice - lowPrice) * 0.78,
    currentPrice
  ));

  // If price dropped below avg, dip-buy target is currentPrice; otherwise bid target is 5% below avg
  const suggestedBuy = currentPrice <= avgPrice
    ? currentPrice
    : roundToEaStep(Math.min(currentPrice, avgPrice * 0.96));

  const suggestedSell = Math.max(
    meanReversionTarget,
    roundToEaStep(suggestedBuy * 1.09)
  );

  const flip = calcNetFlip(suggestedBuy, suggestedSell);
  const instantFlip = calcNetFlip(currentPrice, highPrice);

  // Price range floor proximity (0% = at EA minprice floor, 100% = extinct at maxprice)
  const minP = Number(player.min_price || 0);
  const maxP = Number(player.max_price || 0);
  const rangePct = maxP > minP
    ? Number((Math.max(0, Math.min(100, ((currentPrice - minP) / (maxP - minP)) * 100))).toFixed(1))
    : 50;

  // Cross-platform arbitrage spread
  const crossSpreadPct = currentPrice > 0 && otherPrice > 0
    ? Number((((Math.abs(currentPrice - otherPrice)) / Math.min(currentPrice, otherPrice)) * 100).toFixed(2))
    : 0;

  // Quantitative Trade Score (0 - 100)
  let score = 0;
  // 1. Positive post-tax ROI potential from recent range
  score += Math.min(35, Math.max(0, instantFlip.roiPct * 2.2));
  // 2. Dip below window average (mean reversion edge)
  const belowAvgPct = avgPrice > 0 ? ((avgPrice - currentPrice) / avgPrice) * 100 : 0;
  score += Math.min(25, Math.max(0, belowAvgPct * 2.5));
  // 3. Intraday volatility (must exceed 5% EA tax)
  score += Math.min(20, Math.max(0, (volatilityPct - 5) * 1.2));
  // 4. Downside protection near min_price floor & SBC fodder ratings (83-89)
  if (rangePct < 20) score += 10;
  if (player.rating >= 83 && player.rating <= 89) score += 10;
  // Penalize untradeable/extinct/super low-margin items
  if (currentPrice <= 350 || rangePct > 95) score -= 25;

  const tradeScore = Math.max(0, Math.min(100, Math.round(score)));

  let signal = 'HOLD';
  if (belowAvgPct >= 3 && instantFlip.roiPct >= 4 && tradeScore >= 55) {
    signal = 'STRONG_BUY';
  } else if (volatilityPct >= 10 && instantFlip.roiPct >= 3) {
    signal = 'SWING';
  } else if (crossSpreadPct >= 14) {
    signal = 'ARB_SPREAD';
  } else if (changePct >= 5 && belowAvgPct < 0) {
    signal = 'BREAKOUT';
  }

  // Coverage info so UI is honest about collected window duration
  const spanMs = usable.length >= 2 ? (usable[usable.length - 1].ts - usable[0].ts) : 0;
  const hasFullWindow = windowSnaps.length >= 2 && spanMs >= windowMs * 0.5;

  return {
    timeframe: timeframeKey,
    platform,
    currentPrice,
    otherPrice,
    openPrice,
    highPrice,
    lowPrice,
    avgPrice,
    changeCoins,
    changePct,
    volatilityPct,
    drawdownPct,
    rangePct,
    crossSpreadPct,
    suggestedBuy,
    suggestedSell,
    netProfit: instantFlip.netProfit > 0 ? instantFlip.netProfit : flip.netProfit,
    netRoiPct: instantFlip.netProfit > 0 ? instantFlip.roiPct : flip.roiPct,
    breakEven: calcNetFlip(currentPrice, currentPrice).breakEven,
    tradeScore,
    signal,
    snapshotCount: windowSnaps.length,
    spanMinutes: Math.round(spanMs / 60000),
    hasFullWindow,
    sparkline: prices.slice(-28)
  };
}

/**
 * Sort enriched player items uniformly by any table column key and direction ('asc' | 'desc').
 */
function sortEnrichedPlayers(items, sortKey = 'rating', dirStr = 'desc') {
  const dir = dirStr === 'asc' ? 1 : -1;
  const keyMap = {
    rank: (x) => Number(x.tradeRank || 0),
    name: (x) => String(x.name || ''),
    rating: (x) => Number(x.rating || 0) * 10000000 + Number(x.metrics?.currentPrice || 0),
    price: (x) => Number(x.metrics?.currentPrice || 0),
    rangeAvg: (x) => Number(x.metrics?.avgPrice || 0),
    rangePct: (x) => Number(x.metrics?.rangePct || 0),
    change: (x) => Number(x.metrics?.changePct || 0),
    changePct: (x) => Number(x.metrics?.changePct || 0),
    trend: (x) => Number(x.metrics?.changePct || 0),
    volatility: (x) => Number(x.metrics?.volatilityPct || 0),
    volatilityPct: (x) => Number(x.metrics?.volatilityPct || 0),
    suggestedBuy: (x) => Number(x.metrics?.suggestedBuy || 0),
    tradeScore: (x) => Number(x.metrics?.tradeScore || 0) * 1000 + Number(x.metrics?.netRoiPct || 0),
    profit: (x) => Number(x.metrics?.netProfit || 0),
    netProfit: (x) => Number(x.metrics?.netProfit || 0),
    roi: (x) => Number(x.metrics?.netRoiPct || 0),
    itemScore: (x) => Number(x.coins_per_point || 999999)
  };
  const getter = keyMap[sortKey] || keyMap.rating;
  return [...items].sort((a, b) => {
    const va = getter(a);
    const vb = getter(b);
    if (typeof va === 'string') return va.localeCompare(vb) * dir;
    return (va - vb) * dir;
  });
}

module.exports = {
  EA_TAX_RATE,
  TIMEFRAMES,
  roundToEaStep,
  estimateItemScore,
  calcNetFlip,
  computeTradeMetrics,
  sortEnrichedPlayers
};
