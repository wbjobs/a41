const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const { v4: uuidv4 } = require('uuid');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '../frontend')));

const workers = new Map();
const tasks = new Map();
const taskSubtasks = new Map();

function splitTask(equation, base, numWorkers) {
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
  
  const numLetters = letters.size;
  const firstLetters = new Set();
  for (const word of [...addends, rightSide]) {
    if (word.length > 0) firstLetters.add(word[0]);
  }
  
  const hasFirst = firstLetters.size > 0;
  const effectiveBase = hasFirst ? base - 1 : base;
  const numShards = Math.max(numWorkers, 1);
  const shardSize = Math.ceil(effectiveBase / numShards);
  
  const shards = [];
  let current = hasFirst ? 1 : 0;
  
  while (current < base) {
    const end = Math.min(current + shardSize - 1, base - 1);
    shards.push({ startNum: current, endNum: end });
    current = end + 1;
  }
  
  return shards;
}

function assignSubtasks(taskId) {
  const task = tasks.get(taskId);
  if (!task) return;
  
  const subtasks = taskSubtasks.get(taskId) || [];
  const pendingSubtasks = subtasks.filter(s => s.status === 'pending');
  const idleWorkers = Array.from(workers.values()).filter(w => w.status === 'idle');
  
  while (pendingSubtasks.length > 0 && idleWorkers.length > 0) {
    const subtask = pendingSubtasks.shift();
    const worker = idleWorkers.shift();
    
    subtask.status = 'running';
    subtask.workerId = worker.id;
    subtask.startTime = Date.now();
    worker.status = 'busy';
    worker.currentTask = taskId;
    worker.currentSubtask = subtask.id;
    
    worker.socket.emit('task:assign', {
      taskId: taskId,
      subtaskId: subtask.id,
      equation: task.equation,
      base: task.base,
      startNum: subtask.startNum,
      endNum: subtask.endNum
    });
    
    console.log(`[Scheduler] 分配子任务 ${subtask.id} 给 Worker ${worker.name}`);
  }
  
  updateTaskProgress(taskId);
}

function updateTaskProgress(taskId) {
  const task = tasks.get(taskId);
  if (!task) return;
  
  const subtasks = taskSubtasks.get(taskId) || [];
  const totalSubtasks = subtasks.length;
  const completedSubtasks = subtasks.filter(s => s.status === 'completed').length;
  const runningSubtasks = subtasks.filter(s => s.status === 'running');
  
  let totalNodes = 0;
  let totalPruned = 0;
  let totalSolutions = 0;
  let totalElapsed = 0;
  
  for (const s of subtasks) {
    if (s.stats) {
      totalNodes += s.stats.nodesExplored || 0;
      totalPruned += s.stats.prunedBranches || 0;
      totalSolutions += s.stats.solutionsFound || 0;
      totalElapsed += s.stats.elapsed || 0;
    }
  }
  
  task.progress = {
    totalSubtasks,
    completedSubtasks,
    runningSubtasks: runningSubtasks.length,
    totalNodes,
    totalPruned,
    totalSolutions,
    totalElapsed,
    subtasks: subtasks.map(s => ({
      id: s.id,
      status: s.status,
      workerId: s.workerId,
      workerName: s.workerName,
      startNum: s.startNum,
      endNum: s.endNum,
      stats: s.stats
    }))
  };
  
  if (task.status === 'running' && completedSubtasks === totalSubtasks && totalSubtasks > 0) {
    task.status = 'completed';
    task.endTime = Date.now();
    console.log(`[Scheduler] 任务完成: ${taskId}, 共找到 ${totalSolutions} 个解`);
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
      connectedAt: Date.now()
    });
    
    console.log(`[Scheduler] Worker 连接: ${workerName || workerId}`);
    
    socket.on('disconnect', () => {
      const worker = workers.get(workerId);
      if (worker) {
        console.log(`[Scheduler] Worker 断开: ${worker.name}`);
        
        if (worker.currentTask) {
          const subtasks = taskSubtasks.get(worker.currentTask) || [];
          for (const s of subtasks) {
            if (s.id === worker.currentSubtask) {
              s.status = 'pending';
              s.workerId = null;
              s.workerName = null;
              break;
            }
          }
          assignSubtasks(worker.currentTask);
        }
        
        workers.delete(workerId);
        broadcastWorkerStatus();
      }
    });
    
    socket.on('task:progress', (data) => {
      const { taskId, subtaskId, nodesExplored, prunedBranches, solutionsFound, elapsed } = data;
      const subtasks = taskSubtasks.get(taskId) || [];
      const subtask = subtasks.find(s => s.id === subtaskId);
      
      if (subtask) {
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
      const { taskId, subtaskId, solutions, stats } = data;
      const task = tasks.get(taskId);
      const subtasks = taskSubtasks.get(taskId) || [];
      const subtask = subtasks.find(s => s.id === subtaskId);
      const worker = workers.get(workerId);
      
      if (subtask) {
        subtask.status = 'completed';
        subtask.stats = stats;
        subtask.endTime = Date.now();
        subtask.solutions = solutions;
      }
      
      if (task) {
        task.solutions = task.solutions.concat(solutions);
      }
      
      if (worker) {
        worker.status = 'idle';
        worker.currentTask = null;
        worker.currentSubtask = null;
      }
      
      console.log(`[Scheduler] 子任务完成: ${subtaskId}, 找到 ${solutions.length} 个解`);
      
      updateTaskProgress(taskId);
      broadcastWorkerStatus();
      
      for (const [tid, t] of tasks) {
        if (t.status === 'running') {
          assignSubtasks(tid);
        }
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
        worker.status = data.status;
        worker.stats = data.stats;
      }
    });
    
    broadcastWorkerStatus();
    
    for (const [tid, t] of tasks) {
      if (t.status === 'running') {
        assignSubtasks(tid);
        break;
      }
    }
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
    connectedAt: w.connectedAt
  }));
  
  io.to('clients').emit('workers:update', workerList);
}

app.post('/api/tasks', (req, res) => {
  const { equation, base = 10 } = req.body;
  
  if (!equation || !equation.includes('=') || !equation.includes('+')) {
    return res.status(400).json({ error: '算式格式错误，应为 A+B=C 或 AB+CD=EF 形式' });
  }
  
  const taskId = uuidv4();
  const numWorkers = workers.size;
  
  const shards = splitTask(equation, base, Math.max(numWorkers, 2));
  
  const subtasks = shards.map((shard, idx) => ({
    id: `${taskId}-shard-${idx}`,
    status: 'pending',
    startNum: shard.startNum,
    endNum: shard.endNum,
    workerId: null,
    workerName: null,
    stats: null,
    solutions: []
  }));
  
  const task = {
    id: taskId,
    equation: equation,
    base: base,
    status: 'running',
    solutions: [],
    startTime: Date.now(),
    endTime: null,
    progress: null
  };
  
  tasks.set(taskId, task);
  taskSubtasks.set(taskId, subtasks);
  
  console.log(`[Scheduler] 创建任务: ${taskId}, 算式: ${equation}, ${subtasks.length} 个子任务`);
  
  assignSubtasks(taskId);
  broadcastWorkerStatus();
  
  res.json({
    taskId,
    status: task.status,
    equation,
    base,
    totalSubtasks: subtasks.length,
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
    connectedAt: w.connectedAt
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
      }
    }
  }
  
  res.json({ status: 'cancelled' });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`[Scheduler] 服务器运行在端口 ${PORT}`);
  console.log(`[Scheduler] 前端页面: http://localhost:${PORT}`);
});

setInterval(broadcastWorkerStatus, 3000);

setInterval(() => {
  for (const [wid, worker] of workers) {
    if (worker.socket) {
      worker.socket.emit('ping:status');
    }
  }
}, 2000);
