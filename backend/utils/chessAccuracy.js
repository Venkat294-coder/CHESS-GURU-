// Independent mathematical implementation of the published Lichess metric.
// References, calibration date and attribution: ../ANALYSIS.txt.
const CLASSIFICATIONS = ['Best', 'Excellent', 'Good', 'Inaccuracy', 'Mistake', 'Blunder'];
const BADGE_COLORS = { Best: '#4ade80', Excellent: '#22d3ee', Good: '#60a5fa', Inaccuracy: '#facc15', Mistake: '#fb923c', Blunder: '#f87171' };

function scoreToCentipawns(score) {
  if (!score || !['cp', 'mate'].includes(score.type) || !Number.isFinite(score.value)) throw new Error('Missing or invalid engine evaluation.');
  return score.type === 'mate' ? (score.value > 0 ? 1000 : -1000) : score.value;
}

function winPercent(cp) {
  return 100 / (1 + Math.exp(-0.00368208 * Math.max(-1000, Math.min(1000, cp))));
}

function moveAccuracy(before, after) {
  if (after >= before) return 100;
  const calibrated = 103.1668100711649 * Math.exp((after - before) * 0.04354415386753951);
  return Math.max(0, Math.min(100, calibrated - 3.166924740191411 + 1));
}

function gameAccuracy(whiteWinPercents, colors) {
  if (whiteWinPercents.length !== colors.length + 1 || whiteWinPercents.some(n => !Number.isFinite(n))) throw new Error('Incomplete evaluations.');
  const size = Math.max(2, Math.min(8, Math.floor(colors.length / 10)));
  const deviations = [];
  for (let start = 0; start <= Math.max(0, whiteWinPercents.length - size); start++) {
    const window = whiteWinPercents.slice(start, start + size);
    const mean = window.reduce((a, b) => a + b, 0) / window.length;
    const variance = window.reduce((sum, value) => sum + (value - mean) ** 2, 0) / window.length;
    deviations.push(Math.max(0.5, Math.min(12, Math.sqrt(variance))));
  }
  const padding = Math.max(0, Math.min(size, whiteWinPercents.length) - 2);
  const weights = [...Array(padding).fill(deviations[0]), ...deviations];
  const result = {};
  for (const color of ['w', 'b']) {
    let weightSum = 0, weightedSum = 0, reciprocalSum = 0, n = 0;
    colors.forEach((mover, i) => {
      if (mover !== color) return;
      const before = color === 'w' ? whiteWinPercents[i] : 100 - whiteWinPercents[i];
      const after = color === 'w' ? whiteWinPercents[i + 1] : 100 - whiteWinPercents[i + 1];
      const accuracy = moveAccuracy(before, after);
      weightedSum += accuracy * weights[i];
      weightSum += weights[i];
      // Upstream Maths.harmonicMean floors each denominator at 1, including zero accuracy.
      reciprocalSum += 1 / Math.max(1, accuracy);
      n++;
    });
    result[color] = n ? (weightedSum / weightSum + n / reciprocalSum) / 2 : null;
  }
  return result;
}

function classifyMove(loss, bestMatch, thresholds) {
  if (bestMatch) return 'Best';
  for (const [category, limit] of [['Excellent', thresholds.excellent], ['Good', thresholds.good], ['Inaccuracy', thresholds.inaccuracy], ['Mistake', thresholds.mistake]]) {
    if (loss <= limit) return category;
  }
  return 'Blunder';
}

module.exports = { CLASSIFICATIONS, BADGE_COLORS, scoreToCentipawns, winPercent, moveAccuracy, gameAccuracy, classifyMove };
