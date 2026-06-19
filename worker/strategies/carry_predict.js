const { getLetters, getFirstLetters, wordToNumber } = require('./common');

const STRATEGY_NAME = 'carry_predict';
const STRATEGY_LABEL = '低位进位预判';
const STRATEGY_DESC = '从低位列开始逐列验证，提前预判进位值是否合理，在低位就能发现矛盾并剪枝';

function solve(addends, sum, base, startNum, endNum, isCancelled, stats, progressCallback) {
  const letters = getLetters(addends, sum);
  const firstLetters = getFirstLetters(addends, sum);
  const n = letters.length;
  
  const used = new Array(base).fill(false);
  const mapping = {};
  const solutions = [];
  
  const columnLetters = buildColumnOrder(addends, sum, letters);
  const sortedLetters = columnLetters.orderedLetters;
  const columnMap = columnLetters.columnMap;
  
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
      
      const columnsWithLetter = columnMap[letter] || [];
      for (const colIdx of columnsWithLetter) {
        const canCheck = checkColumnCarry(addends, sum, mapping, colIdx);
        if (canCheck === false) {
          valid = false;
          stats.prunedBranches++;
          stats.pruningByDepth[idx] = (stats.pruningByDepth[idx] || 0) + 1;
          stats.pruningReasons.carryPredict = (stats.pruningReasons.carryPredict || 0) + 1;
          break;
        }
      }
      
      if (valid && idx >= Math.min(3, n - 1)) {
        valid = checkFullPartial(addends, sum, mapping);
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

function buildColumnOrder(addends, sum, letters) {
  const maxLen = Math.max(...addends.map(w => w.length), sum.length);
  const letterSet = new Set(letters);
  const orderedLetters = [];
  const columnMap = {};
  const seenLetters = new Set();
  
  for (let i = 0; i < maxLen; i++) {
    const colIdx = maxLen - 1 - i;
    const colLetters = [];
    
    for (const word of addends) {
      const pos = word.length - 1 - i;
      if (pos >= 0) {
        const ch = word[pos];
        if (letterSet.has(ch) && !seenLetters.has(ch)) {
          colLetters.push(ch);
          seenLetters.add(ch);
          if (!columnMap[ch]) columnMap[ch] = [];
          columnMap[ch].push(colIdx);
        }
      }
    }
    
    const sumPos = sum.length - 1 - i;
    if (sumPos >= 0) {
      const ch = sum[sumPos];
      if (letterSet.has(ch) && !seenLetters.has(ch)) {
        colLetters.push(ch);
        seenLetters.add(ch);
        if (!columnMap[ch]) columnMap[ch] = [];
        columnMap[ch].push(colIdx);
      }
    }
    
    orderedLetters.push(...colLetters);
  }
  
  for (const ch of letters) {
    if (!seenLetters.has(ch)) {
      orderedLetters.push(ch);
    }
  }
  
  return { orderedLetters, columnMap };
}

function checkColumnCarry(addends, sum, mapping, colFromRight) {
  const maxLen = Math.max(...addends.map(w => w.length), sum.length);
  const colFromLeft = maxLen - 1 - colFromRight;
  
  if (colFromRight < 0 || colFromRight >= maxLen) return true;
  
  let columnSum = 0;
  let allAddendsKnown = true;
  
  for (const word of addends) {
    const pos = word.length - 1 - colFromRight;
    if (pos >= 0) {
      const ch = word[pos];
      if (mapping[ch] === undefined) {
        allAddendsKnown = false;
        break;
      }
      columnSum += mapping[ch];
    }
  }
  
  if (!allAddendsKnown) return true;
  
  let carry = 0;
  for (let c = 0; c < colFromRight; c++) {
    let cSum = carry;
    let cKnown = true;
    
    for (const word of addends) {
      const pos = word.length - 1 - c;
      if (pos >= 0) {
        const ch = word[pos];
        if (mapping[ch] === undefined) {
          cKnown = false;
          break;
        }
        cSum += mapping[ch];
      }
    }
    
    if (!cKnown) return true;
    
    const sumPos = sum.length - 1 - c;
    if (sumPos >= 0) {
      const sumCh = sum[sumPos];
      if (mapping[sumCh] === undefined) return true;
      if (mapping[sumCh] !== cSum % 10) return false;
      carry = Math.floor(cSum / 10);
    } else {
      carry = Math.floor(cSum / 10);
    }
  }
  
  columnSum += carry;
  
  const sumPos = sum.length - 1 - colFromRight;
  if (sumPos >= 0) {
    const sumCh = sum[sumPos];
    if (mapping[sumCh] !== undefined) {
      if (mapping[sumCh] !== columnSum % 10) return false;
    }
  }
  
  return true;
}

function checkFullPartial(addends, sum, mapping) {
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
