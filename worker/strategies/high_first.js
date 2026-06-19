const { getLetters, getFirstLetters, wordToNumber } = require('./common');

const STRATEGY_NAME = 'high_first';
const STRATEGY_LABEL = '高位优先搜索';
const STRATEGY_DESC = '优先搜索高位字母（首字母），尽早约束进位关系，利用首字母不为零规则大幅剪枝';

function solve(addends, sum, base, startNum, endNum, isCancelled, stats, progressCallback) {
  const letters = getLetters(addends, sum);
  const firstLetters = getFirstLetters(addends, sum);
  const n = letters.length;
  
  const used = new Array(base).fill(false);
  const mapping = {};
  const solutions = [];
  
  const sortedLetters = [...letters].sort((a, b) => {
    const aFirst = firstLetters.has(a) ? 1 : 0;
    const bFirst = firstLetters.has(b) ? 1 : 0;
    if (bFirst !== aFirst) return bFirst - aFirst;
    let aWeight = 0, bWeight = 0;
    for (const word of [...addends, sum]) {
      const aPos = word.indexOf(a);
      const bPos = word.indexOf(b);
      if (aPos === 0) aWeight += 10;
      if (bPos === 0) bWeight += 10;
      aWeight += (word.length - aPos);
      bWeight += (word.length - bPos);
    }
    return bWeight - aWeight;
  });
  
  let lastReport = Date.now();
  
  function backtrack(idx) {
    if (isCancelled()) return;
    
    stats.nodesExplored++;
    stats.depth = idx;
    if (idx > stats.maxDepth) stats.maxDepth = idx;
    
    stats.pruningByDepth[idx] = (stats.pruningByDepth[idx] || 0);
    
    if (Date.now() - lastReport > 200) {
      lastReport = Date.now();
      progressCallback({
        nodesExplored: stats.nodesExplored,
        prunedBranches: stats.prunedBranches,
        solutionsFound: stats.solutionsFound,
        depth: idx,
        maxDepth: stats.maxDepth
      });
    }
    
    if (idx === n) {
      let leftSum = 0;
      for (const word of addends) {
        leftSum += wordToNumber(word, mapping);
      }
      const rightSum = wordToNumber(sum, mapping);
      
      if (leftSum === rightSum) {
        solutions.push({ ...mapping });
        stats.solutionsFound++;
      } else {
        stats.pruningByDepth[idx] = (stats.pruningByDepth[idx] || 0) + 1;
      }
      return;
    }
    
    const letter = sortedLetters[idx];
    const isFirst = firstLetters.has(letter);
    
    let start = 0;
    let end = base - 1;
    
    if (idx === 0 && startNum !== undefined && endNum !== undefined) {
      start = Math.max(startNum, isFirst ? 1 : 0);
      end = Math.min(endNum, base - 1);
    } else if (isFirst) {
      start = 1;
    }
    
    for (let digit = start; digit <= end; digit++) {
      if (isCancelled()) return;
      
      if (used[digit]) {
        stats.prunedBranches++;
        stats.pruningByDepth[idx] = (stats.pruningByDepth[idx] || 0) + 1;
        stats.pruningReasons.usedDigit = (stats.pruningReasons.usedDigit || 0) + 1;
        continue;
      }
      
      if (isFirst && digit === 0) {
        stats.prunedBranches++;
        stats.pruningByDepth[idx] = (stats.pruningByDepth[idx] || 0) + 1;
        stats.pruningReasons.leadingZero = (stats.pruningReasons.leadingZero || 0) + 1;
        continue;
      }
      
      mapping[letter] = digit;
      used[digit] = true;
      
      let valid = true;
      if (idx >= Math.min(2, n - 1)) {
        valid = checkPartialHigh(addends, sum, mapping, sortedLetters.slice(0, idx + 1));
        if (!valid) {
          stats.prunedBranches++;
          stats.pruningByDepth[idx] = (stats.pruningByDepth[idx] || 0) + 1;
          stats.pruningReasons.partialCheck = (stats.pruningReasons.partialCheck || 0) + 1;
        }
      }
      
      if (valid) {
        backtrack(idx + 1);
      }
      
      used[digit] = false;
      delete mapping[letter];
    }
  }
  
  backtrack(0);
  
  return solutions;
}

function checkPartialHigh(addends, sum, mapping, assignedLetters) {
  const assigned = new Set(assignedLetters);
  let carry = 0;
  const maxLen = Math.max(...addends.map(w => w.length), sum.length);
  
  for (let i = 0; i < maxLen; i++) {
    let columnSum = carry;
    let hasUnknown = false;
    
    for (const word of addends) {
      const pos = word.length - 1 - i;
      if (pos >= 0) {
        const ch = word[pos];
        if (mapping[ch] === undefined) {
          hasUnknown = true;
          break;
        }
        columnSum += mapping[ch];
      }
    }
    
    if (hasUnknown) return true;
    
    const sumPos = sum.length - 1 - i;
    if (sumPos < 0) {
      if (columnSum % 10 !== 0) return false;
      carry = Math.floor(columnSum / 10);
      continue;
    }
    
    const sumCh = sum[sumPos];
    if (mapping[sumCh] === undefined) return true;
    
    const expected = columnSum % 10;
    if (mapping[sumCh] !== expected) return false;
    
    carry = Math.floor(columnSum / 10);
  }
  
  return carry === 0;
}

module.exports = {
  name: STRATEGY_NAME,
  label: STRATEGY_LABEL,
  description: STRATEGY_DESC,
  solve
};
