const SERVER_URL = window.location.origin;
let socket = null;
let currentTaskId = null;
let chart = null;
let currentTab = 'progress';
let chartData = {
  timestamps: [],
  nodesExplored: [],
  prunedBranches: [],
  solutionsFound: []
};

document.addEventListener('DOMContentLoaded', () => {
  initChart();
  initSocket();
  initEventListeners();
  loadWorkers();
});

function initChart() {
  const chartDom = document.getElementById('chart');
  chart = echarts.init(chartDom);
  updateChart();
  
  window.addEventListener('resize', () => {
    chart.resize();
  });
}

function initSocket() {
  socket = io(SERVER_URL);
  
  socket.on('connect', () => {
    console.log('已连接到调度服务器');
  });
  
  socket.on('disconnect', () => {
    console.log('与调度服务器断开连接');
  });
  
  socket.on('task:update', (data) => {
    handleTaskUpdate(data);
  });
  
  socket.on('workers:update', (workers) => {
    renderWorkers(workers);
  });
}

function initEventListeners() {
  document.getElementById('submitBtn').addEventListener('click', submitTask);
  document.getElementById('cancelBtn').addEventListener('click', cancelTask);
  
  document.querySelectorAll('.example-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.getElementById('equation').value = btn.dataset.eq;
    });
  });
  
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentTab = btn.dataset.tab;
      updateChart();
    });
  });
}

async function loadWorkers() {
  try {
    const res = await fetch(`${SERVER_URL}/api/workers`);
    const workers = await res.json();
    renderWorkers(workers);
  } catch (err) {
    console.error('加载 Worker 列表失败:', err);
  }
}

function renderWorkers(workers) {
  const container = document.getElementById('workersList');
  const countEl = document.getElementById('workerCount');
  const busyEl = document.getElementById('busyWorkerCount');
  const idleEl = document.getElementById('idleWorkerCount');
  
  countEl.textContent = workers.length;
  busyEl.textContent = workers.filter(w => w.status === 'busy').length;
  idleEl.textContent = workers.filter(w => w.status === 'idle').length;
  
  if (workers.length === 0) {
    container.innerHTML = '<div class="empty-state">等待 Worker 节点连接...</div>';
    return;
  }
  
  container.innerHTML = workers.map(w => `
    <div class="worker-item">
      <div class="worker-info">
        <span class="worker-status-dot ${w.status}"></span>
        <div>
          <div class="worker-name">${w.name}</div>
          <div class="worker-status-text">
            ${w.status === 'idle' ? '空闲' : '计算中'}
            ${w.tasksCompleted ? ` · 已完成 ${w.tasksCompleted} 个分片` : ''}
          </div>
        </div>
      </div>
      <div style="font-size: 0.8em; color: #999; text-align: right;">
        ${w.currentTask ? '运行中' : '待命'}
      </div>
    </div>
  `).join('');
}

async function submitTask() {
  const equation = document.getElementById('equation').value.trim();
  const base = parseInt(document.getElementById('base').value);
  
  if (!equation) {
    alert('请输入算式');
    return;
  }
  
  if (!equation.includes('=') || !equation.includes('+')) {
    alert('算式格式错误，应为 A+B=C 形式');
    return;
  }
  
  document.getElementById('submitBtn').disabled = true;
  document.getElementById('cancelBtn').disabled = false;
  
  chartData = {
    timestamps: [],
    nodesExplored: [],
    prunedBranches: [],
    solutionsFound: []
  };
  
  try {
    const res = await fetch(`${SERVER_URL}/api/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ equation, base })
    });
    
    const data = await res.json();
    
    if (res.ok) {
      currentTaskId = data.taskId;
      console.log('任务已提交:', data.taskId);
    } else {
      alert('提交失败: ' + data.error);
      document.getElementById('submitBtn').disabled = false;
      document.getElementById('cancelBtn').disabled = true;
    }
  } catch (err) {
    console.error('提交任务失败:', err);
    alert('提交失败，请检查服务器连接');
    document.getElementById('submitBtn').disabled = false;
    document.getElementById('cancelBtn').disabled = true;
  }
}

async function cancelTask() {
  if (!currentTaskId) return;
  
  if (!confirm('确定要停止计算吗？')) return;
  
  try {
    await fetch(`${SERVER_URL}/api/tasks/${currentTaskId}`, {
      method: 'DELETE'
    });
  } catch (err) {
    console.error('取消任务失败:', err);
  }
  
  document.getElementById('submitBtn').disabled = false;
  document.getElementById('cancelBtn').disabled = true;
}

function handleTaskUpdate(data) {
  if (data.taskId !== currentTaskId) return;
  
  renderTaskStatus(data);
  renderSolutions(data.solutions || [], data.progress);
  
  if (data.progress && data.progress.totalNodes !== undefined) {
    const now = new Date();
    chartData.timestamps.push(now.toLocaleTimeString());
    chartData.nodesExplored.push(data.progress.totalNodes);
    chartData.prunedBranches.push(data.progress.totalPruned);
    chartData.solutionsFound.push(data.progress.totalSolutions);
    
    if (chartData.timestamps.length > 50) {
      chartData.timestamps.shift();
      chartData.nodesExplored.shift();
      chartData.prunedBranches.shift();
      chartData.solutionsFound.shift();
    }
    
    updateChart(data.progress);
  }
  
  if (data.status === 'completed' || data.status === 'cancelled') {
    document.getElementById('submitBtn').disabled = false;
    document.getElementById('cancelBtn').disabled = true;
    
    if (data.status === 'completed') {
      console.log('任务完成，共找到', data.solutions?.length || 0, '个解');
    }
  }
}

function renderTaskStatus(data) {
  const container = document.getElementById('taskStatus');
  const progress = data.progress || {};
  const { totalSubtasks = 0, completedSubtasks = 0, runningSubtasks = 0 } = progress;
  
  const percent = totalSubtasks > 0 ? Math.round((completedSubtasks / totalSubtasks) * 100) : 0;
  
  let statusText = '';
  let statusClass = '';
  
  switch (data.status) {
    case 'running':
      statusText = '🔄 计算中...';
      statusClass = 'warning';
      break;
    case 'completed':
      statusText = '✅ 已完成';
      statusClass = 'success';
      break;
    case 'cancelled':
      statusText = '⏹ 已取消';
      statusClass = 'info';
      break;
    default:
      statusText = '📋 等待中';
      statusClass = 'primary';
  }
  
  const elapsed = data.endTime 
    ? ((data.endTime - data.startTime) / 1000).toFixed(2)
    : progress.totalElapsed 
      ? (progress.totalElapsed / 1000).toFixed(2)
      : '0.00';
  
  container.innerHTML = `
    <div class="task-summary">
      <div class="stat-box ${statusClass}">
        <div class="stat-label">状态</div>
        <div class="stat-value">${statusText}</div>
      </div>
      <div class="stat-box primary">
        <div class="stat-label">子任务</div>
        <div class="stat-value">${completedSubtasks}/${totalSubtasks}</div>
      </div>
      <div class="stat-box info">
        <div class="stat-label">探索节点</div>
        <div class="stat-value">${formatNumber(progress.totalNodes || 0)}</div>
      </div>
      <div class="stat-box success">
        <div class="stat-label">找到解</div>
        <div class="stat-value">${progress.totalSolutions || 0}</div>
      </div>
    </div>
    
    <div class="progress-bar">
      <div class="progress-fill" style="width: ${percent}%">
        ${percent > 10 ? percent + '%' : ''}
      </div>
    </div>
    
    <div style="display: flex; justify-content: space-between; color: #7f8c8d; font-size: 0.9em; margin-top: 8px;">
      <span>剪枝分支: ${formatNumber(progress.totalPruned || 0)}</span>
      <span>耗时: ${elapsed} 秒</span>
      <span>运行中: ${runningSubtasks} 个分片</span>
    </div>
    
    ${progress.subtasks ? renderSubtasks(progress.subtasks) : ''}
  `;
}

function renderSubtasks(subtasks) {
  return `
    <div class="subtasks-list" style="margin-top: 16px;">
      ${subtasks.map(s => `
        <div class="subtask-item ${s.status}" title="分片 ${s.startNum}-${s.endNum} ${s.workerName || ''}">
          ${s.startNum}-${s.endNum}
        </div>
      `).join('')}
    </div>
    <div style="margin-top: 10px; font-size: 0.8em; color: #999;">
      <span style="display: inline-block; width: 12px; height: 12px; background: #bdc3c7; border-radius: 3px; vertical-align: middle; margin-right: 4px;"></span> 等待
      <span style="display: inline-block; width: 12px; height: 12px; background: #f39c12; border-radius: 3px; vertical-align: middle; margin: 0 4px 0 12px;"></span> 运行中
      <span style="display: inline-block; width: 12px; height: 12px; background: #27ae60; border-radius: 3px; vertical-align: middle; margin: 0 4px 0 12px;"></span> 已完成
    </div>
  `;
}

function renderSolutions(solutions, progress) {
  const container = document.getElementById('solutions');
  
  if (!solutions || solutions.length === 0) {
    container.innerHTML = '<div class="empty-state">暂无结果，正在计算中...</div>';
    return;
  }
  
  const displaySolutions = solutions.slice(0, 10);
  
  container.innerHTML = `
    <div style="margin-bottom: 12px; color: #7f8c8d; font-size: 0.9em;">
      共找到 <strong style="color: #27ae60;">${solutions.length}</strong> 个解
      ${solutions.length > 10 ? '（显示前10个）' : ''}
    </div>
    ${displaySolutions.map((sol, idx) => renderSolutionItem(sol, idx + 1)).join('')}
  `;
}

function renderSolutionItem(solution, index) {
  const letters = Object.keys(solution).sort();
  const equation = document.getElementById('equation').value.trim();
  
  let equationWithNums = equation;
  for (const letter of letters) {
    const regex = new RegExp(letter, 'g');
    equationWithNums = equationWithNums.replace(regex, solution[letter]);
  }
  
  return `
    <div class="solution-item">
      <div class="solution-index">解 #${index}</div>
      <div class="solution-mapping">
        ${letters.map(l => `
          <span class="letter-pair">
            <span class="letter">${l}</span>
            <span class="equals">=</span>
            <span class="digit">${solution[l]}</span>
          </span>
        `).join('')}
      </div>
      <div class="solution-equation">
        ${equationWithNums}
      </div>
    </div>
  `;
}

function updateChart(progress) {
  let option;
  
  if (currentTab === 'progress') {
    option = {
      title: {
        text: '节点探索与解的数量',
        left: 'center',
        textStyle: { fontSize: 14, color: '#2c3e50' }
      },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'cross' }
      },
      legend: {
        data: ['探索节点', '剪枝分支', '找到解'],
        bottom: 0
      },
      grid: {
        left: '3%',
        right: '4%',
        bottom: '15%',
        top: '15%',
        containLabel: true
      },
      xAxis: {
        type: 'category',
        boundaryGap: false,
        data: chartData.timestamps
      },
      yAxis: [
        {
          type: 'value',
          name: '数量',
          position: 'left'
        }
      ],
      series: [
        {
          name: '探索节点',
          type: 'line',
          smooth: true,
          data: chartData.nodesExplored,
          lineStyle: { color: '#667eea', width: 2 },
          itemStyle: { color: '#667eea' },
          areaStyle: {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: 'rgba(102, 126, 234, 0.3)' },
              { offset: 1, color: 'rgba(102, 126, 234, 0.05)' }
            ])
          }
        },
        {
          name: '剪枝分支',
          type: 'line',
          smooth: true,
          data: chartData.prunedBranches,
          lineStyle: { color: '#f39c12', width: 2 },
          itemStyle: { color: '#f39c12' }
        },
        {
          name: '找到解',
          type: 'line',
          smooth: true,
          data: chartData.solutionsFound,
          lineStyle: { color: '#27ae60', width: 2 },
          itemStyle: { color: '#27ae60' }
        }
      ]
    };
  } else if (currentTab === 'prune') {
    const totalNodes = chartData.nodesExplored[chartData.nodesExplored.length - 1] || 0;
    const totalPruned = chartData.prunedBranches[chartData.prunedBranches.length - 1] || 0;
    const pruneRate = totalNodes + totalPruned > 0 
      ? ((totalPruned / (totalNodes + totalPruned)) * 100).toFixed(1) 
      : 0;
    
    option = {
      title: {
        text: `剪枝效率分析 (剪枝率: ${pruneRate}%)`,
        left: 'center',
        textStyle: { fontSize: 14, color: '#2c3e50' }
      },
      tooltip: {
        trigger: 'item',
        formatter: '{b}: {c} ({d}%)'
      },
      legend: {
        orient: 'vertical',
        left: 'left',
        top: 'middle'
      },
      series: [
        {
          name: '计算统计',
          type: 'pie',
          radius: ['40%', '70%'],
          center: ['60%', '55%'],
          avoidLabelOverlap: false,
          itemStyle: {
            borderRadius: 10,
            borderColor: '#fff',
            borderWidth: 2
          },
          label: {
            show: true,
            formatter: '{b}\n{d}%'
          },
          data: [
            { value: totalNodes, name: '有效探索', itemStyle: { color: '#667eea' } },
            { value: totalPruned, name: '剪枝分支', itemStyle: { color: '#f39c12' } }
          ]
        }
      ]
    };
  } else if (currentTab === 'subtasks') {
    const subtasks = progress?.subtasks || [];
    
    if (subtasks.length === 0) {
      option = {
        title: {
          text: '子任务分布',
          left: 'center',
          textStyle: { fontSize: 14, color: '#2c3e50' }
        },
        graphic: {
          type: 'text',
          left: 'center',
          top: 'middle',
          style: {
            text: '暂无数据',
            fontSize: 16,
            fill: '#999'
          }
        }
      };
    } else {
      const categories = subtasks.map((s, i) => `分片${i + 1}`);
      const nodeData = subtasks.map(s => s.stats?.nodesExplored || 0);
      const pruneData = subtasks.map(s => s.stats?.prunedBranches || 0);
      const solutionData = subtasks.map(s => s.stats?.solutionsFound || 0);
      
      option = {
        title: {
          text: '各子任务计算量分布',
          left: 'center',
          textStyle: { fontSize: 14, color: '#2c3e50' }
        },
        tooltip: {
          trigger: 'axis',
          axisPointer: { type: 'shadow' }
        },
        legend: {
          data: ['探索节点', '剪枝分支', '找到解'],
          bottom: 0
        },
        grid: {
          left: '3%',
          right: '4%',
          bottom: '15%',
          top: '15%',
          containLabel: true
        },
        xAxis: {
          type: 'category',
          data: categories,
          axisLabel: {
            rotate: 45,
            fontSize: 10
          }
        },
        yAxis: {
          type: 'value',
          name: '数量'
        },
        series: [
          {
            name: '探索节点',
            type: 'bar',
            data: nodeData,
            itemStyle: { color: '#667eea' }
          },
          {
            name: '剪枝分支',
            type: 'bar',
            data: pruneData,
            itemStyle: { color: '#f39c12' }
          },
          {
            name: '找到解',
            type: 'bar',
            data: solutionData,
            itemStyle: { color: '#27ae60' }
          }
        ]
      };
    }
  } else if (currentTab === 'load') {
    const workerLoad = progress?.workerLoad || {};
    const workerIds = Object.keys(workerLoad);
    
    if (workerIds.length === 0) {
      option = {
        title: {
          text: '节点负载均衡',
          left: 'center',
          textStyle: { fontSize: 14, color: '#2c3e50' }
        },
        graphic: {
          type: 'text',
          left: 'center',
          top: 'middle',
          style: {
            text: '暂无数据',
            fontSize: 16,
            fill: '#999'
          }
        }
      };
    } else {
      const names = workerIds.map(id => workerLoad[id].name || id.slice(0, 8));
      const completedData = workerIds.map(id => workerLoad[id].completed || 0);
      const runningData = workerIds.map(id => workerLoad[id].running || 0);
      const nodeData = workerIds.map(id => workerLoad[id].nodes || 0);
      
      const totalCompleted = completedData.reduce((a, b) => a + b, 0);
      const avgCompleted = totalCompleted / workerIds.length;
      const variance = workerIds.length > 1
        ? Math.sqrt(completedData.reduce((sum, val) => sum + Math.pow(val - avgCompleted, 2), 0) / workerIds.length)
        : 0;
      const loadBalance = totalCompleted > 0 
        ? ((1 - variance / avgCompleted) * 100).toFixed(1) 
        : '0.0';
      
      option = {
        title: {
          text: `节点负载均衡 (均衡度: ${loadBalance}%)`,
          left: 'center',
          textStyle: { fontSize: 14, color: '#2c3e50' }
        },
        tooltip: {
          trigger: 'axis',
          axisPointer: { type: 'shadow' }
        },
        legend: {
          data: ['已完成分片', '运行中分片', '探索节点'],
          bottom: 0
        },
        grid: {
          left: '3%',
          right: '4%',
          bottom: '15%',
          top: '15%',
          containLabel: true
        },
        xAxis: {
          type: 'category',
          data: names
        },
        yAxis: [
          {
            type: 'value',
            name: '分片数',
            position: 'left'
          },
          {
            type: 'value',
            name: '节点数',
            position: 'right'
          }
        ],
        series: [
          {
            name: '已完成分片',
            type: 'bar',
            data: completedData,
            itemStyle: { color: '#27ae60' },
            yAxisIndex: 0
          },
          {
            name: '运行中分片',
            type: 'bar',
            data: runningData,
            itemStyle: { color: '#f39c12' },
            yAxisIndex: 0
          },
          {
            name: '探索节点',
            type: 'line',
            data: nodeData,
            itemStyle: { color: '#667eea' },
            lineStyle: { width: 3 },
            yAxisIndex: 1,
            smooth: true
          }
        ]
      };
    }
  }
  
  chart.setOption(option);
}

function formatNumber(num) {
  if (num >= 1000000) {
    return (num / 1000000).toFixed(2) + 'M';
  } else if (num >= 1000) {
    return (num / 1000).toFixed(1) + 'K';
  }
  return num.toString();
}
