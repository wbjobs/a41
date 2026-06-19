const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const { v4: uuidv4 } = require('uuid');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  pingInterval: 5000,
  pingTimeout: 10000
});

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '../frontend')));

const SHARD_MULTIPLIER = 6;
const TASK_TIMEOUT_MS = 15000;
const HEARTBEAT_INTERVAL = 3000;

const workers = new Map();
const tasks = new Map();
const taskSubtasks = new Map();
const strategyReports = new Map();
const availableStrategies = new Map();

function splitTask(equation, base, numShards) {
  const parts = equation.split('=');
  const leftSide = parts[0].trim();
  const rightSide = parts[1].trim();
  const addends = leftSide.split('+').map(s => s.trim());
  
  const letters = new Set();
  for (const word of [...addends, rightSide]) {
    for (const ch of word) {
      letters.add(ch);
    }
  }
  
  const firstLetters = new Set();
  for (const word of [...addends, rightSide]) {
    if (word.length > 0) firstLetters.add(word[0]);
  }
  
  const hasFirst = firstLetters.size > 0;
  const start = hasFirst ? 1 : 0;
  const end = base - 1;
  const totalRange = end - start + 1;
  
  numShards = Math.max(1, Math.min(numShards, totalRange));
  const shardSize = Math.ceil(totalRange / numShards);
  
  const shards = [];
  let current = start;
  
  while (current <= end) {
    const shardEnd = Math.min(current + shardSize - 1, end);
    shards.push({ startNum: current, endNum: shardEnd });
    current = shardEnd + 1;
  }
  
  return shards;
}

function getPendingSubtask(taskId) {
  const subtasks = taskSubtasks.get(taskId);
  if (!subtasks) return null;
  
  const pending = subtasks.find(s => s.status === 'pending');
  return pending || null;
}

function assignSubtaskToWorker(worker) {
  for (const [taskId, task] of tasks) {
    if (task.status !== 'running') continue;
    
    const subtask = getPendingSubtask(taskId);
    if (!subtask) continue;
    
    subtask.status = 'running';
    subtask.workerId = worker.id;
    subtask.workerName = worker.name;
    subtask.startTime = Date.now();
    subtask.lastHeartbeat = Date.now();
    
    worker.status = 'busy';
    worker.currentTask = taskId;
    worker.currentSubtask = subtask.id;
    
    worker.socket.emit('task:assign', {
      taskId: taskId,
      subtaskId: subtask.id,
      equation: task.equation,
      base: task.base,
      strategy: task.strategy || 'high_first',
      startNum: subtask.startNum,
      endNum: subtask.endNum
    });
    
    console.log(`[Scheduler] 分配子任务 ${subtask.id} (${subtask.startNum}-${subtask.endNum}) 给 Worker ${worker.name}`);
    updateTaskProgress(taskId);
    return true;
  }
  
  return false;
}

function checkTimeoutSubtasks() {
  const now = Date.now();
  
  for (const [taskId, task] of tasks) {
    if (task.status !== 'running') continue;
    
    const subtasks = taskSubtasks.get(taskId);
    if (!subtasks) continue;
    
    let hasTimeout = false;
    
    for (const subtask of subtasks) {
      if (subtask.status === 'running' && subtask.lastHeartbeat) {
        const elapsed = now - subtask.lastHeartbeat;
        if (elapsed > TASK_TIMEOUT_MS) {
          console.log(`[Scheduler] 子任务超时: ${subtask.id}, 耗时 ${elapsed}ms, 重新分配`);
          
          const worker = workers.get(subtask.workerId);
          if (worker) {
            worker.status = 'idle';
            worker.currentTask = null;
            worker.currentSubtask = null;
          }
          
          subtask.status = 'pending';
          subtask.workerId = null;
          subtask.workerName = null;
          subtask.startTime = null;
          subtask.lastHeartbeat = null;
          subtask.timeoutCount = (subtask.timeoutCount || 0) + 1;
          
          hasTimeout = true;
        }
      }
    }
    
    if (hasTimeout) {
      updateTaskProgress(taskId);
      assignTasksToIdleWorkers();
    }
  }
}

function assignTasksToIdleWorkers() {
  const idleWorkers = Array.from(workers.values()).filter(w => w.status === 'idle');
  
  for (const worker of idleWorkers) {
    const assigned = assignSubtaskToWorker(worker);
    if (!assigned) break;
  }
  
  broadcastWorkerStatus();
}

function updateTaskProgress(taskId) {
  const task = tasks.get(taskId);
  if (!task) return;
  
  const subtasks = taskSubtasks.get(taskId) || [];
  const totalSubtasks = subtasks.length;
  const completedSubtasks = subtasks.filter(s => s.status === 'completed').length;
  const runningSubtasks = subtasks.filter(s => s.status === 'running');
  const pendingSubtasks = subtasks.filter(s => s.status === 'pending');
  
  let totalNodes = 0;
  let totalPruned = 0;
  let totalSolutions = 0;
  let totalElapsed = 0;
  
  const workerLoad = {};
  
  for (const s of subtasks) {
    if (s.stats) {
      totalNodes += s.stats.nodesExplored || 0;
      totalPruned += s.stats.prunedBranches || 0;
      totalSolutions += s.stats.solutionsFound || 0;
      totalElapsed += s.stats.elapsed || 0;
    }
    
    if (s.workerId && (s.status === 'running' || s.status === 'completed')) {
      if (!workerLoad[s.workerId]) {
        workerLoad[s.workerId] = { name: s.workerName, completed: 0, running: 0, nodes: 0 };
      }
      if (s.status === 'completed') {
        workerLoad[s.workerId].completed++;
      } else if (s.status === 'running') {
        workerLoad[s.workerId].running++;
      }
      if (s.stats) {
        workerLoad[s.workerId].nodes += s.stats.nodesExplored || 0;
      }
    }
  }
  
  task.progress = {
    totalSubtasks,
    completedSubtasks,
    runningSubtasks: runningSubtasks.length,
    pendingSubtasks: pendingSubtasks.length,
    totalNodes,
    totalPruned,
    totalSolutions,
    totalElapsed,
    workerLoad,
    subtasks: subtasks.map(s => ({
      id: s.id,
      status: s.status,
      workerId: s.workerId,
      workerName: s.workerName,
      startNum: s.startNum,
      endNum: s.endNum,
      stats: s.stats,
      timeoutCount: s.timeoutCount || 0
    }))
  };
  
  if (task.status === 'running' && completedSubtasks === totalSubtasks && totalSubtasks > 0) {
    task.status = 'completed';
    task.endTime = Date.now();
    console.log(`[Scheduler] 任务完成: ${taskId}, 共找到 ${totalSolutions} 个解, 总耗时 ${(task.endTime - task.startTime) / 1000}s`);
  }
  
  io.to('clients').emit('task:update', {
    taskId,
    status: task.status,
    progress: task.progress,
    solutions: task.solutions,
    startTime: task.startTime,
    endTime: task.endTime
  });
}

io.on('connection', (socket) => {
  const workerId = socket.handshake.query.workerId;
  const workerName = socket.handshake.query.workerName;
  
  if (workerId) {
    workers.set(workerId, {
      id: workerId,
      name: workerName || workerId.slice(0, 8),
      socket: socket,
      status: 'idle',
      currentTask: null,
      currentSubtask: null,
      connectedAt: Date.now(),
      tasksCompleted: 0
    });
    
    console.log(`[Scheduler] Worker 连接: ${workerName || workerId}, 共 ${workers.size} 个节点`);
    
    socket.on('disconnect', (reason) => {
      const worker = workers.get(workerId);
      if (worker) {
        console.log(`[Scheduler] Worker 断开: ${worker.name}, 原因: ${reason}`);
        
        if (worker.currentTask) {
          const subtasks = taskSubtasks.get(worker.currentTask) || [];
          for (const s of subtasks) {
            if (s.id === worker.currentSubtask) {
              s.status = 'pending';
              s.workerId = null;
              s.workerName = null;
              s.lastHeartbeat = null;
              console.log(`[Scheduler] 子任务 ${s.id} 重新入队（节点断开）`);
              break;
            }
          }
          updateTaskProgress(worker.currentTask);
        }
        
        workers.delete(workerId);
        broadcastWorkerStatus();
        
        setTimeout(assignTasksToIdleWorkers, 100);
      }
    });
    
    socket.on('task:progress', (data) => {
      const { taskId, subtaskId, nodesExplored, prunedBranches, solutionsFound, elapsed } = data;
      const subtasks = taskSubtasks.get(taskId) || [];
      const subtask = subtasks.find(s => s.id === subtaskId);
      
      if (subtask) {
        subtask.lastHeartbeat = Date.now();
        subtask.stats = {
          nodesExplored,
          prunedBranches,
          solutionsFound,
          elapsed
        };
        updateTaskProgress(taskId);
      }
    });
    
    socket.on('task:complete', (data) => {
      const { taskId, subtaskId, strategy, solutions, stats } = data;
      const task = tasks.get(taskId);
      const subtasks = taskSubtasks.get(taskId) || [];
      const subtask = subtasks.find(s => s.id === subtaskId);
      const worker = workers.get(workerId);
      
      if (subtask) {
        subtask.status = 'completed';
        subtask.stats = stats;
        subtask.endTime = Date.now();
        subtask.solutions = solutions;
        subtask.strategy = strategy;
      }
      
      if (task) {
        task.solutions = task.solutions.concat(solutions);
      }
      
      if (worker) {
        worker.status = 'idle';
        worker.currentTask = null;
        worker.currentSubtask = null;
        worker.tasksCompleted = (worker.tasksCompleted || 0) + 1;
      }
      
      console.log(`[Scheduler] 子任务完成: ${subtaskId}, 策略: ${strategy}, 找到 ${solutions.length} 个解, Worker: ${worker?.name}`);
      
      updateTaskProgress(taskId);
      broadcastWorkerStatus();
      
      if (task && stats) {
        const taskStrategy = task.strategy || 'high_first';
        if (!strategyReports.has(taskId)) {
          strategyReports.set(taskId, {
            equation: task.equation,
            base: task.base,
            strategy: taskStrategy,
            subtaskStats: []
          });
        }
        const report = strategyReports.get(taskId);
        report.subtaskStats.push({
          subtaskId,
          strategy,
          stats
        });
      }
      
      setImmediate(() => {
        if (worker && worker.status === 'idle') {
          assignSubtaskToWorker(worker);
        }
      });
    });
    
    socket.on('task:request', () => {
      const worker = workers.get(workerId);
      if (worker && worker.status === 'idle') {
        assignSubtaskToWorker(worker);
      }
    });
    
    socket.on('task:error', (data) => {
      const { taskId, subtaskId, error } = data;
      const subtasks = taskSubtasks.get(taskId) || [];
      const subtask = subtasks.find(s => s.id === subtaskId);
      const worker = workers.get(workerId);
      
      if (subtask) {
        subtask.status = 'failed';
        subtask.error = error;
      }
      
      if (worker) {
        worker.status = 'idle';
        worker.currentTask = null;
        worker.currentSubtask = null;
      }
      
      console.error(`[Scheduler] 子任务失败: ${subtaskId}, 错误: ${error}`);
      
      updateTaskProgress(taskId);
      broadcastWorkerStatus();
    });
    
    socket.on('pong:status', (data) => {
      const worker = workers.get(workerId);
      if (worker) {
        worker.lastPong = Date.now();
        if (data.stats) worker.stats = data.stats;
      }
    });
    
    socket.on('worker:strategies', (strategies) => {
      const worker = workers.get(workerId);
      if (worker) {
        worker.strategies = strategies;
        for (const s of strategies) {
          if (!availableStrategies.has(s.name)) {
            availableStrategies.set(s.name, s);
          }
        }
      }
    });
    
    broadcastWorkerStatus();
    
    setImmediate(() => {
      const worker = workers.get(workerId);
      if (worker) {
        assignSubtaskToWorker(worker);
      }
    });
  } else {
    socket.join('clients');
    console.log('[Scheduler] 前端客户端连接');
    
    socket.on('disconnect', () => {
      console.log('[Scheduler] 前端客户端断开');
    });
  }
});

function broadcastWorkerStatus() {
  const workerList = Array.from(workers.values()).map(w => ({
    id: w.id,
    name: w.name,
    status: w.status,
    currentTask: w.currentTask,
    currentSubtask: w.currentSubtask,
    connectedAt: w.connectedAt,
    tasksCompleted: w.tasksCompleted || 0
  }));
  
  io.to('clients').emit('workers:update', workerList);
}

app.post('/api/tasks', (req, res) => {
  const { equation, base = 10, shards, strategy = 'high_first' } = req.body;
  
  if (!equation || !equation.includes('=') || !equation.includes('+')) {
    return res.status(400).json({ error: '算式格式错误，应为 A+B=C 或 AB+CD=EF 形式' });
  }
  
  const taskId = uuidv4();
  const numWorkers = Math.max(workers.size, 1);
  const numShards = shards || Math.max(numWorkers * SHARD_MULTIPLIER, 4);
  
  const shardList = splitTask(equation, base, numShards);
  
  const subtasks = shardList.map((shard, idx) => ({
    id: `${taskId}-shard-${idx}`,
    status: 'pending',
    startNum: shard.startNum,
    endNum: shard.endNum,
    workerId: null,
    workerName: null,
    stats: null,
    solutions: [],
    timeoutCount: 0
  }));
  
  const task = {
    id: taskId,
    equation: equation,
    base: base,
    strategy: strategy,
    status: 'running',
    solutions: [],
    startTime: Date.now(),
    endTime: null,
    progress: null
  };
  
  tasks.set(taskId, task);
  taskSubtasks.set(taskId, subtasks);
  
  console.log(`[Scheduler] 创建任务: ${taskId}`);
  console.log(`  算式: ${equation}`);
  console.log(`  进制: ${base}`);
  console.log(`  策略: ${strategy}`);
  console.log(`  分片数: ${subtasks.length} (${numWorkers} 个 Worker)`);
  
  assignTasksToIdleWorkers();
  broadcastWorkerStatus();
  
  res.json({
    taskId,
    status: task.status,
    equation,
    base,
    strategy,
    totalSubtasks: subtasks.length,
    numWorkers,
    startTime: task.startTime
  });
});

app.get('/api/tasks/:taskId', (req, res) => {
  const task = tasks.get(req.params.taskId);
  if (!task) {
    return res.status(404).json({ error: '任务不存在' });
  }
  
  res.json({
    taskId: task.id,
    equation: task.equation,
    base: task.base,
    status: task.status,
    solutions: task.solutions,
    progress: task.progress,
    startTime: task.startTime,
    endTime: task.endTime
  });
});

app.get('/api/tasks', (req, res) => {
  const taskList = Array.from(tasks.values()).map(t => ({
    taskId: t.id,
    equation: t.equation,
    base: t.base,
    status: t.status,
    solutions: t.solutions.length,
    startTime: t.startTime,
    endTime: t.endTime
  }));
  
  res.json(taskList);
});

app.get('/api/workers', (req, res) => {
  const workerList = Array.from(workers.values()).map(w => ({
    id: w.id,
    name: w.name,
    status: w.status,
    currentTask: w.currentTask,
    currentSubtask: w.currentSubtask,
    connectedAt: w.connectedAt,
    tasksCompleted: w.tasksCompleted || 0
  }));
  
  res.json(workerList);
});

app.delete('/api/tasks/:taskId', (req, res) => {
  const taskId = req.params.taskId;
  const task = tasks.get(taskId);
  
  if (!task) {
    return res.status(404).json({ error: '任务不存在' });
  }
  
  task.status = 'cancelled';
  task.endTime = Date.now();
  
  const subtasks = taskSubtasks.get(taskId) || [];
  for (const s of subtasks) {
    if (s.status === 'running' && s.workerId) {
      const worker = workers.get(s.workerId);
      if (worker && worker.socket) {
        worker.socket.emit('task:cancel', taskId);
        worker.status = 'idle';
        worker.currentTask = null;
        worker.currentSubtask = null;
      }
    }
  }
  
  broadcastWorkerStatus();
  res.json({ status: 'cancelled' });
});

app.get('/api/debug/load-balance', (req, res) => {
  const result = {};
  
  for (const [taskId, task] of tasks) {
    const subtasks = taskSubtasks.get(taskId) || [];
    const workerStats = {};
    
    for (const s of subtasks) {
      if (s.workerId) {
        if (!workerStats[s.workerId]) {
          workerStats[s.workerId] = {
            name: s.workerName,
            completed: 0,
            running: 0,
            totalNodes: 0
          };
        }
        if (s.status === 'completed') {
          workerStats[s.workerId].completed++;
          workerStats[s.workerId].totalNodes += s.stats?.nodesExplored || 0;
        } else if (s.status === 'running') {
          workerStats[s.workerId].running++;
          workerStats[s.workerId].totalNodes += s.stats?.nodesExplored || 0;
        }
      }
    }
    
    result[taskId] = {
      equation: task.equation,
      status: task.status,
      totalShards: subtasks.length,
      workerStats
    };
  }
  
  res.json(result);
});

app.get('/api/strategies', (req, res) => {
  const strategyList = Array.from(availableStrategies.values());
  
  if (strategyList.length === 0) {
    return res.json([
      { name: 'high_first', label: '高位优先搜索', description: '优先搜索高位字母，尽早约束进位关系' },
      { name: 'carry_predict', label: '低位进位预判', description: '从低位列开始逐列验证，提前预判进位值' },
      { name: 'frequency_heuristic', label: '频率启发式', description: '按字母频率和位置权重排序搜索' }
    ]);
  }
  
  res.json(strategyList);
});

app.get('/api/strategy-report/:taskId', (req, res) => {
  const taskId = req.params.taskId;
  const report = strategyReports.get(taskId);
  
  if (!report) {
    return res.status(404).json({ error: '报告不存在' });
  }
  
  const subtaskStats = report.subtaskStats;
  const totalNodes = subtaskStats.reduce((s, st) => s + (st.stats?.nodesExplored || 0), 0);
  const totalPruned = subtaskStats.reduce((s, st) => s + (st.stats?.prunedBranches || 0), 0);
  const totalElapsed = subtaskStats.reduce((s, st) => s + (st.stats?.elapsed || 0), 0);
  const totalSolutions = subtaskStats.reduce((s, st) => s + (st.stats?.solutionsFound || 0), 0);
  
  const pruneRate = totalNodes + totalPruned > 0 
    ? (totalPruned / (totalNodes + totalPruned) * 100).toFixed(1) 
    : '0.0';
  
  const pruningReasons = {};
  for (const st of subtaskStats) {
    const reasons = st.stats?.pruningReasons || {};
    for (const [key, val] of Object.entries(reasons)) {
      pruningReasons[key] = (pruningReasons[key] || 0) + val;
    }
  }
  
  const pruningByDepth = {};
  for (const st of subtaskStats) {
    const byDepth = st.stats?.pruningByDepth || {};
    for (const [depth, count] of Object.entries(byDepth)) {
      pruningByDepth[depth] = (pruningByDepth[depth] || 0) + count;
    }
  }
  
  res.json({
    taskId,
    equation: report.equation,
    base: report.base,
    strategy: report.strategy,
    summary: {
      totalNodes,
      totalPruned,
      totalElapsed,
      totalSolutions,
      pruneRate: parseFloat(pruneRate),
      pruningReasons,
      pruningByDepth
    },
    subtaskStats
  });
});

app.get('/api/strategy-compare', (req, res) => {
  const taskIds = req.query.tasks?.split(',').filter(Boolean);
  
  if (!taskIds || taskIds.length < 2) {
    return res.status(400).json({ error: '至少需要两个任务ID进行对比，用法: ?tasks=id1,id2' });
  }
  
  const comparison = [];
  
  for (const tid of taskIds) {
    const report = strategyReports.get(tid);
    const task = tasks.get(tid);
    
    if (!report && !task) continue;
    
    const subtaskStats = report?.subtaskStats || [];
    const totalNodes = subtaskStats.reduce((s, st) => s + (st.stats?.nodesExplored || 0), 0);
    const totalPruned = subtaskStats.reduce((s, st) => s + (st.stats?.prunedBranches || 0), 0);
    const totalElapsed = subtaskStats.reduce((s, st) => s + (st.stats?.elapsed || 0), 0);
    const totalSolutions = subtaskStats.reduce((s, st) => s + (st.stats?.solutionsFound || 0), 0);
    
    const pruningReasons = {};
    for (const st of subtaskStats) {
      const reasons = st.stats?.pruningReasons || {};
      for (const [key, val] of Object.entries(reasons)) {
        pruningReasons[key] = (pruningReasons[key] || 0) + val;
      }
    }
    
    comparison.push({
      taskId: tid,
      strategy: task?.strategy || report?.strategy || 'unknown',
      equation: task?.equation || report?.equation || '',
      totalNodes,
      totalPruned,
      totalElapsed,
      totalSolutions,
      pruneRate: totalNodes + totalPruned > 0 
        ? parseFloat((totalPruned / (totalNodes + totalPruned) * 100).toFixed(1))
        : 0,
      pruningReasons
    });
  }
  
  res.json(comparison);
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`[Scheduler] 服务器运行在端口 ${PORT}`);
  console.log(`[Scheduler] 前端页面: http://localhost:${PORT}`);
  console.log(`[Scheduler] 分片倍数: ${SHARD_MULTIPLIER}x`);
  console.log(`[Scheduler] 任务超时: ${TASK_TIMEOUT_MS / 1000}s`);
});

setInterval(broadcastWorkerStatus, 3000);

setInterval(checkTimeoutSubtasks, HEARTBEAT_INTERVAL);

setInterval(() => {
  for (const [wid, worker] of workers) {
    if (worker.socket) {
      worker.socket.emit('ping:status');
    }
  }
}, 5000);
