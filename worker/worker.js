const { io } = require('socket.io-client');
const { v4: uuidv4 } = require('uuid');

const SCHEDULER_URL = process.env.SCHEDULER_URL || 'http://localhost:3000';
const WORKER_ID = process.env.WORKER_ID || uuidv4().slice(0, 8);
const WORKER_NAME = process.env.WORKER_NAME || `worker-${WORKER_ID}`;

let currentTask = null;
let isCancelled = false;
let stats = {
  nodesExplored: 0,
  prunedBranches: 0,
  solutionsFound: 0,
  startTime: null,
  depth: 0,
  maxDepth: 0
};

function parseEquation(equation) {
  const parts = equation.split('=');
  if (parts.length !== 2) throw new Error('算式格式错误，缺少等号');
  
  const leftSide = parts[0].trim();
  const rightSide = parts[1].trim();
  
  const addends = leftSide.split('+').map(s => s.trim());
  const sum = rightSide;
  
  return { addends, sum };
}

function getLetters(addends, sum) {
  const letters = new Set();
  for (const word of [...addends, sum]) {
    for (const ch of word) {
      letters.add(ch);
    }
  }
  return Array.from(letters);
}

function getFirstLetters(addends, sum) {
  const firsts = new Set();
  for (const word of [...addends, sum]) {
    if (word.length > 0) firsts.add(word[0]);
  }
  return firsts;
}

function wordToNumber(word, mapping) {
  let num = 0;
  for (const ch of word) {
    num = num * 10 + mapping[ch];
  }
  return num;
}

function solveCryptarithmetic(addends, sum, base, startNum, endNum, progressCallback) {
  const letters = getLetters(addends, sum);
  const firstLetters = getFirstLetters(addends, sum);
  const n = letters.length;
  
  if (n > 10 && base === 10) {
    throw new Error('10进制下字母数量不能超过10个');
  }
  
  const used = new Array(base).fill(false);
  const mapping = {};
  const solutions = [];
  
  const sortedLetters = [...letters].sort((a, b) => {
    const aFirst = firstLetters.has(a) ? 1 : 0;
    const bFirst = firstLetters.has(b) ? 1 : 0;
    return bFirst - aFirst;
  });
  
  let lastReport = Date.now();
  
  function backtrack(idx) {
    if (isCancelled) return;
    
    stats.nodesExplored++;
    stats.depth = idx;
    if (idx > stats.maxDepth) stats.maxDepth = idx;
    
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
      if (isCancelled) return;
      
      if (used[digit]) {
        stats.prunedBranches++;
        continue;
      }
      
      if (isFirst && digit === 0) {
        stats.prunedBranches++;
        continue;
      }
      
      mapping[letter] = digit;
      used[digit] = true;
      
      let valid = true;
      if (idx >= Math.min(3, n - 1)) {
        valid = checkPartial(addends, sum, mapping, sortedLetters.slice(0, idx + 1));
        if (!valid) {
          stats.prunedBranches++;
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

function checkPartial(addends, sum, mapping, assignedLetters) {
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

function connect() {
  console.log(`[Worker ${WORKER_NAME}] 连接调度服务器: ${SCHEDULER_URL}`);
  
  const socket = io(SCHEDULER_URL, {
    query: { workerId: WORKER_ID, workerName: WORKER_NAME }
  });
  
  socket.on('connect', () => {
    console.log(`[Worker ${WORKER_NAME}] 已连接，ID: ${socket.id}`);
  });
  
  socket.on('disconnect', () => {
    console.log(`[Worker ${WORKER_NAME}] 断开连接`);
    currentTask = null;
    isCancelled = true;
  });
  
  socket.on('task:assign', (taskData) => {
    console.log(`[Worker ${WORKER_NAME}] 收到任务: ${taskData.taskId}, 分片: ${taskData.startNum}-${taskData.endNum}`);
    
    currentTask = taskData;
    isCancelled = false;
    stats = {
      nodesExplored: 0,
      prunedBranches: 0,
      solutionsFound: 0,
      startTime: Date.now(),
      depth: 0,
      maxDepth: 0
    };
    
    try {
      const { addends, sum } = parseEquation(taskData.equation);
      const base = taskData.base || 10;
      
      const progressCallback = (progress) => {
        socket.emit('task:progress', {
          taskId: taskData.taskId,
          subtaskId: taskData.subtaskId,
          workerId: WORKER_ID,
          ...progress,
          elapsed: Date.now() - stats.startTime
        });
      };
      
      const solutions = solveCryptarithmetic(
        addends, sum, base,
        taskData.startNum, taskData.endNum,
        progressCallback
      );
      
      const elapsed = Date.now() - stats.startTime;
      
      console.log(`[Worker ${WORKER_NAME}] 任务完成: ${taskData.taskId}, 找到 ${solutions.length} 个解, 耗时 ${elapsed}ms`);
      
      socket.emit('task:complete', {
        taskId: taskData.taskId,
        subtaskId: taskData.subtaskId,
        workerId: WORKER_ID,
        solutions: solutions.map(s => ({ ...s })),
        stats: {
          ...stats,
          elapsed
        }
      });
      
      currentTask = null;
    } catch (err) {
      console.error(`[Worker ${WORKER_NAME}] 任务出错:`, err.message);
      socket.emit('task:error', {
        taskId: taskData.taskId,
        subtaskId: taskData.subtaskId,
        workerId: WORKER_ID,
        error: err.message
      });
      currentTask = null;
    }
  });
  
  socket.on('task:cancel', (taskId) => {
    if (currentTask && currentTask.taskId === taskId) {
      console.log(`[Worker ${WORKER_NAME}] 取消任务: ${taskId}`);
      isCancelled = true;
    }
  });
  
  socket.on('ping:status', () => {
    socket.emit('pong:status', {
      workerId: WORKER_ID,
      workerName: WORKER_NAME,
      status: currentTask ? 'busy' : 'idle',
      currentTask: currentTask ? currentTask.taskId : null,
      stats: currentTask ? {
        nodesExplored: stats.nodesExplored,
        prunedBranches: stats.prunedBranches,
        solutionsFound: stats.solutionsFound,
        elapsed: Date.now() - stats.startTime
      } : null
    });
  });
}

connect();
