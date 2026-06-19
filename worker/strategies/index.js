const highFirst = require('./high_first');
const carryPredict = require('./carry_predict');
const frequencyHeuristic = require('./frequency_heuristic');

const strategies = {
  high_first: highFirst,
  carry_predict: carryPredict,
  frequency_heuristic: frequencyHeuristic
};

function getStrategy(name) {
  const strategy = strategies[name];
  if (!strategy) {
    throw new Error(`未知策略: ${name}, 可用策略: ${Object.keys(strategies).join(', ')}`);
  }
  return strategy;
}

function listStrategies() {
  return Object.values(strategies).map(s => ({
    name: s.name,
    label: s.label,
    description: s.description
  }));
}

module.exports = { getStrategy, listStrategies };
