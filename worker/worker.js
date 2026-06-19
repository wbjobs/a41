const { io } = require('socket.io-client');
const { v4: uuidv4 } = require('uuid');
const { getStrategy, listStrategies } = require('./strategies');
const { parseEquation } = require('./strategies/common');

const SCHEDULER_URL = process.env.SCHEDULER_URL || 'http://localhost:3000';
const WORKER_ID = process.env.WORKER_ID || uuidv4().slice(0, 8);
const WORKER_NAME = process.env.WORKER_NAME || `worker-${WORKER_ID}`;

let currentTask = null;
let cancelFlag = false;
let stats = {};

function connect() {
  console.log(`[Worker ${WORKER_NAME}] 连接调度服务器: ${SCHEDULER_URL}`);
  
  const socket = io(SCHEDULER_URL, {
    query: { workerId: WORKER_ID, workerName: WORKER_NAME }
  });
  
  socket.on('connect', () => {
    console.log(`[Worker ${WORKER_NAME}] 已连接，ID: ${socket.id}`);
    socket.emit('worker:strategies', listStrategies());
  });
  
  socket.on('disconnect', () => {
    console.log(`[Worker ${WORKER_NAME}] 断开连接`);
    currentTask = null;
    cancelFlag = true;
  });
  
  socket.on('task:assign', (taskData) => {
    const strategyName = taskData.strategy || 'high_first';
    console.log(`[Worker ${WORKER_NAME}] 收到任务: ${taskData.taskId}, 分片: ${taskData.startNum}-${taskData.endNum}, 策略: ${strategyName}`);
    
    currentTask = taskData;
    cancelFlag = false;
    stats = {
      nodesExplored: 0,
      prunedBranches: 0,
      solutionsFound: 0,
      startTime: Date.now(),
      depth: 0,
      maxDepth: 0,
      pruningByDepth: {},
      pruningReasons: {
        usedDigit: 0,
        leadingZero: 0,
        partialCheck: 0,
        carryPredict: 0,
        constraintProp: 0
      }
    };
    
    try {
      const strategy = getStrategy(strategyName);
      const { addends, sum } = parseEquation(taskData.equation);
      const base = taskData.base || 10;
      
      const progressCallback = (progress) => {
        socket.emit('task:progress', {
          taskId: taskData.taskId,
          subtaskId: taskData.subtaskId,
          workerId: WORKER_ID,
          strategy: strategyName,
          ...progress,
          elapsed: Date.now() - stats.startTime
        });
      };
      
      const isCancelled = () => cancelFlag;
      
      const solutions = strategy.solve(
        addends, sum, base,
        taskData.startNum, taskData.endNum,
        isCancelled, stats, progressCallback
      );
      
      const elapsed = Date.now() - stats.startTime;
      
      console.log(`[Worker ${WORKER_NAME}] 任务完成: ${taskData.taskId}, 策略: ${strategyName}, 找到 ${solutions.length} 个解, 耗时 ${elapsed}ms`);
      
      socket.emit('task:complete', {
        taskId: taskData.taskId,
        subtaskId: taskData.subtaskId,
        workerId: WORKER_ID,
        strategy: strategyName,
        solutions: solutions.map(s => ({ ...s })),
        stats: {
          nodesExplored: stats.nodesExplored,
          prunedBranches: stats.prunedBranches,
          solutionsFound: stats.solutionsFound,
          maxDepth: stats.maxDepth,
          pruningByDepth: stats.pruningByDepth,
          pruningReasons: stats.pruningReasons,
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
      cancelFlag = true;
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
