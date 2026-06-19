const { getLetters, getFirstLetters, wordToNumber } = require('./common');

const STRATEGY_NAME = 'frequency_heuristic';
const STRATEGY_LABEL = '频率启发式';
const STRATEGY_DESC = '按字母在算式中出现的频率和位置权重排序，高频高位字母优先搜索，结合约束传播减少搜索空间';

function solve(addends, sum, base, startNum, endNum, isCancelled, stats, progressCallback) {
  const letters = getLetters(addends, sum);
  const firstLetters = getFirstLetters(addends, sum);
  const n = letters.length;
  
  const used = new Array(base).fill(false);
  const mapping = {};
  const solutions = [];
  
  const sortedLetters = sortByFrequency(letters, addends, sum, firstLetters);
  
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
    
    const digitOrder = optimizeDigitOrder(letter, idx, addends, sum, mapping, start, end, used, base);
    
    for (const digit of digitOrder) {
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
      
      if (idx >= 1) {
        const constraintResult = constraintPropagate(addends, sum, mapping, used, base);
        if (!constraintResult.feasible) {
          valid = false;
          stats.prunedBranches++;
          stats.pruningByDepth[idx] = (stats.pruningByDepth[idx] || 0) + 1;
          stats.pruningReasons.constraintProp = (stats.pruningReasons.constraintProp || 0) + 1;
        }
      }
      
      if (valid && idx >= Math.min(2, n - 1)) {
        valid = checkPartial(addends, sum, mapping);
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

function sortByFrequency(letters, addends, sum, firstLetters) {
  const weightMap = {};
  
  for (const ch of letters) {
    weightMap[ch] = 0;
    
    if (firstLetters.has(ch)) weightMap[ch] += 100;
    
    for (const word of [...addends, sum]) {
      for (let i = 0; i < word.length; i++) {
        if (word[i] === ch) {
          weightMap[ch] += (i === 0 ? 20 : 1);
          weightMap[ch] += Math.max(0, (word.length - i) * 2);
        }
      }
    }
    
    let count = 0;
    for (const word of [...addends, sum]) {
      for (const c of word) {
        if (c === ch) count++;
      }
    }
    weightMap[ch] += count * 5;
  }
  
  return [...letters].sort((a, b) => weightMap[b] - weightMap[a]);
}

function optimizeDigitOrder(letter, idx, addends, sum, mapping, start, end, used, base) {
  const digits = [];
  
  for (let d = start; d <= end; d++) {
    if (!used[d]) digits.push(d);
  }
  
  const maxLen = Math.max(...addends.map(w => w.length), sum.length);
  let isHighPosition = false;
  for (const word of [...addends, sum]) {
    const pos = word.indexOf(letter);
    if (pos === 0) isHighPosition = true;
  }
  
  if (isHighPosition) {
    digits.sort((a, b) => b - a);
  } else {
    digits.sort((a, b) => {
      const aScore = Math.abs(a - base / 2);
      const bScore = Math.abs(b - base / 2);
      return aScore - bScore;
    });
  }
  
  return digits;
}

function constraintPropagate(addends, sum, mapping, used, base) {
  const allWords = [...addends, sum];
  const maxLen = Math.max(...allWords.map(w => w.length));
  
  for (let col = 0; col < maxLen; col++) {
    const addendLetters = [];
    let allAddendsKnown = true;
    
    for (const word of addends) {
      const pos = word.length - 1 - col;
      if (pos >= 0) {
        const ch = word[pos];
        if (mapping[ch] === undefined) {
          allAddendsKnown = false;
        } else {
          addendLetters.push({ ch, val: mapping[ch] });
        }
      }
    }
    
    const sumPos = sum.length - 1 - col;
    const sumCh = sumPos >= 0 ? sum[sumPos] : null;
    
    if (sumCh && mapping[sumCh] !== undefined && allAddendsKnown && addendLetters.length > 0) {
      continue;
    }
    
    if (addendLetters.length >= 2 && sumCh && mapping[sumCh] !== undefined) {
      const sumVal = mapping[sumCh];
      const knownSum = addendLetters.reduce((s, l) => s + l.val, 0);
      
      if (knownSum > sumVal + 9 * (addends.length + 1)) {
        return { feasible: false };
      }
    }
  }
  
  return { feasible: true };
}

function checkPartial(addends, sum, mapping) {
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
    
    if (mapping[sumCh] !== columnSum % 10) return false;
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
