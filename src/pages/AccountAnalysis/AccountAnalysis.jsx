import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useDatabase } from '../../hooks/useDatabase';
import { useToast } from '../../components/Toast';
import Modal from '../../components/Modal';
import { formatCurrency, currencySymbols } from '../../utils/format';
import Chart from 'chart.js/auto';
import { api } from '../../services/api';

export default function AccountAnalysis() {
  const { accounts, transactions, settings, salaryHistory, isPro } = useDatabase();
  const { showToast } = useToast();

  const monthsList = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];

  const shortMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  // Current date defaults
  const now = new Date();
  const [selectedAccountId, setSelectedAccountId] = useState('all');
  const [timeframeMode, setTimeframeMode] = useState('monthly'); // 'monthly' | 'yearly'
  const [selectedMonth, setSelectedMonth] = useState(now.getMonth());
  const [selectedYear, setSelectedYear] = useState(now.getFullYear());
  const [searchTerm, setSearchTerm] = useState('');
  const [typeFilter, setTypeFilter] = useState('all'); // 'all', 'income', 'outcome'

  // Modal inspection state
  const [selectedTx, setSelectedTx] = useState(null);
  const [selectedTxImageBase64, setSelectedTxImageBase64] = useState('');

  // Ref for bottom combo chart canvas
  const comboChartRef = useRef(null);
  const chartInstanceRef = useRef(null);

  // Available years derived from transactions + current year
  const availableYears = useMemo(() => {
    const yearsSet = new Set([now.getFullYear()]);
    transactions.forEach(t => {
      const y = new Date(t.date).getFullYear();
      if (!isNaN(y)) yearsSet.add(y);
    });
    return Array.from(yearsSet).sort((a, b) => b - a);
  }, [transactions]);

  // Set default account on load if needed
  useEffect(() => {
    if (selectedAccountId !== 'all' && accounts.length > 0) {
      const exists = accounts.some(a => a.id === selectedAccountId);
      if (!exists) {
        setSelectedAccountId(accounts[0].id);
      }
    }
  }, [accounts, selectedAccountId]);

  // Load image attachment if transaction has one
  useEffect(() => {
    if (selectedTx && selectedTx.imagePath) {
      async function loadImage() {
        const res = await api.readImageBase64(selectedTx.imagePath);
        if (res.success) {
          setSelectedTxImageBase64(res.base64);
        } else {
          console.error(res.error);
          setSelectedTxImageBase64('');
        }
      }
      loadImage();
    } else {
      setSelectedTxImageBase64('');
    }
  }, [selectedTx]);

  const handleOpenImage = async (path) => {
    if (!isPro) {
      showToast('Viewing receipt images requires a MoneyMate Pro license.', 'warning');
      return;
    }
    if (!path) return;
    try {
      const res = await api.openFile(path);
      if (res.success) {
        showToast('Opening transaction image...');
      } else {
        showToast(`Failed to open image: ${res.error}`, 'error');
      }
    } catch (err) {
      console.error(err);
      showToast('Error launching image viewer.', 'error');
    }
  };

  const findSalaryRecord = (tx) => {
    if (!tx) return null;
    if (tx.salaryRecordId) {
      return salaryHistory?.find(s => s.id === tx.salaryRecordId);
    }
    if (tx.category === 'Salary') {
      return salaryHistory?.find(s => s.netSalary === tx.amount && s.paymentDate === tx.date);
    }
    return null;
  };

  // Helper to determine flow for an account
  const getTxFlow = (tx, accId) => {
    if (accId === 'all') {
      if (['Income', 'Deposit', 'Refund'].includes(tx.type)) {
        return { isInflow: true, isOutflow: false, isTransfer: false, amount: tx.amount };
      }
      if (['Expense', 'Withdrawal', 'online payment', 'Online Payment', 'Bill & Payment'].includes(tx.type)) {
        return { isInflow: false, isOutflow: true, isTransfer: false, amount: tx.amount };
      }
      if (tx.type === 'Online/Account cash transfer') {
        return { isInflow: false, isOutflow: false, isTransfer: true, amount: tx.amount };
      }
      return { isInflow: false, isOutflow: false, isTransfer: false, amount: 0 };
    }

    if (tx.bankId === accId) {
      if (['Income', 'Deposit', 'Refund'].includes(tx.type)) {
        return { isInflow: true, isOutflow: false, isTransfer: false, amount: tx.amount };
      }
      if (['Expense', 'Withdrawal', 'online payment', 'Online Payment', 'Online/Account cash transfer', 'Bill & Payment'].includes(tx.type)) {
        return { isInflow: false, isOutflow: true, isTransfer: tx.type === 'Online/Account cash transfer', amount: tx.amount };
      }
    } else if (tx.type === 'Online/Account cash transfer' && tx.targetBankId === accId) {
      return { isInflow: true, isOutflow: false, isTransfer: true, amount: tx.amount };
    }

    return { isInflow: false, isOutflow: false, isTransfer: false, amount: 0 };
  };

  // Compute all account transactions with running balance
  const accountTransactionsWithBalance = useMemo(() => {
    // 1. Filter transactions belonging to selected account
    const rawTx = transactions.filter(t => {
      if (selectedAccountId === 'all') return true;
      return t.bankId === selectedAccountId || (t.type === 'Online/Account cash transfer' && t.targetBankId === selectedAccountId);
    });

    // 2. Sort chronologically (oldest to newest) to compute accurate running balance
    const sortedAsc = [...rawTx].sort((a, b) => new Date(a.date) - new Date(b.date) || transactions.indexOf(a) - transactions.indexOf(b));

    let running = 0;
    const computed = sortedAsc.map((tx, idx) => {
      const flow = getTxFlow(tx, selectedAccountId);
      if (flow.isInflow) {
        running += flow.amount;
      } else if (flow.isOutflow) {
        running -= flow.amount;
      }

      return {
        ...tx,
        isInflow: flow.isInflow,
        isOutflow: flow.isOutflow,
        isTransfer: flow.isTransfer,
        runningBalance: running,
        originalIndex: idx
      };
    });

    return computed;
  }, [transactions, selectedAccountId]);

  // Filter transactions for the selected timeframe (Month or Year)
  const filteredPeriodTransactions = useMemo(() => {
    return accountTransactionsWithBalance.filter(tx => {
      const d = new Date(tx.date);
      if (isNaN(d.getTime())) return false;

      if (timeframeMode === 'monthly') {
        return d.getMonth() === selectedMonth && d.getFullYear() === selectedYear;
      } else {
        return d.getFullYear() === selectedYear;
      }
    });
  }, [accountTransactionsWithBalance, timeframeMode, selectedMonth, selectedYear]);

  // Aggregate totals for the selected period
  const periodTotals = useMemo(() => {
    let income = 0;
    let outcome = 0;
    let incomeCount = 0;
    let outcomeCount = 0;
    let transferCount = 0;

    filteredPeriodTransactions.forEach(tx => {
      if (tx.isInflow) {
        income += tx.amount;
        incomeCount++;
      } else if (tx.isOutflow) {
        outcome += tx.amount;
        outcomeCount++;
      } else if (tx.isTransfer) {
        transferCount++;
      }
    });

    const net = income - outcome;
    const totalCount = filteredPeriodTransactions.length;
    const totalVolume = income + outcome;
    const savingsRate = income > 0 ? ((net / income) * 100).toFixed(1) : (outcome === 0 ? '0.0' : '-100.0');

    return {
      income,
      outcome,
      net,
      incomeCount,
      outcomeCount,
      transferCount,
      totalCount,
      totalVolume,
      savingsRate
    };
  }, [filteredPeriodTransactions]);

  // Filter for the breakdown table based on search and type filter
  const displayedTableTransactions = useMemo(() => {
    let list = [...filteredPeriodTransactions];

    if (typeFilter === 'income') {
      list = list.filter(t => t.isInflow);
    } else if (typeFilter === 'outcome') {
      list = list.filter(t => t.isOutflow);
    }

    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase();
      list = list.filter(t =>
        (t.category && t.category.toLowerCase().includes(q)) ||
        (t.payee && t.payee.toLowerCase().includes(q)) ||
        (t.description && t.description.toLowerCase().includes(q)) ||
        (t.type && t.type.toLowerCase().includes(q))
      );
    }

    // Sort descending (latest transaction first) for display
    return list.sort((a, b) => new Date(b.date) - new Date(a.date) || b.originalIndex - a.originalIndex);
  }, [filteredPeriodTransactions, typeFilter, searchTerm]);

  // Data for the Combo Chart: calculate 12 months for selectedYear
  const monthlyChartData = useMemo(() => {
    const monthlyStats = Array.from({ length: 12 }, (_, i) => ({
      monthIdx: i,
      monthName: shortMonths[i],
      income: 0,
      outcome: 0,
      net: 0,
      txCount: 0
    }));

    accountTransactionsWithBalance.forEach(tx => {
      const d = new Date(tx.date);
      if (d.getFullYear() === selectedYear) {
        const m = d.getMonth();
        if (m >= 0 && m < 12) {
          if (tx.isInflow) {
            monthlyStats[m].income += tx.amount;
            monthlyStats[m].txCount++;
          } else if (tx.isOutflow) {
            monthlyStats[m].outcome += tx.amount;
            monthlyStats[m].txCount++;
          }
        }
      }
    });

    monthlyStats.forEach(m => {
      m.net = m.income - m.outcome;
    });

    // Key highlights
    let peakIncomeMonth = monthlyStats[0];
    let peakOutcomeMonth = monthlyStats[0];
    let totalAnnualIncome = 0;
    let totalAnnualOutcome = 0;

    monthlyStats.forEach(m => {
      totalAnnualIncome += m.income;
      totalAnnualOutcome += m.outcome;
      if (m.income > peakIncomeMonth.income) peakIncomeMonth = m;
      if (m.outcome > peakOutcomeMonth.outcome) peakOutcomeMonth = m;
    });

    const annualNet = totalAnnualIncome - totalAnnualOutcome;
    const avgMonthlyIncome = totalAnnualIncome / 12;
    const avgMonthlyOutcome = totalAnnualOutcome / 12;

    return {
      monthlyStats,
      peakIncomeMonth,
      peakOutcomeMonth,
      totalAnnualIncome,
      totalAnnualOutcome,
      annualNet,
      avgMonthlyIncome,
      avgMonthlyOutcome
    };
  }, [accountTransactionsWithBalance, selectedYear]);

  // Render Combo Chart via Chart.js
  useEffect(() => {
    if (!comboChartRef.current) return;

    if (chartInstanceRef.current) {
      chartInstanceRef.current.destroy();
      chartInstanceRef.current = null;
    }

    const ctx = comboChartRef.current.getContext('2d');
    const isLight = settings?.theme === 'light';
    const textColor = isLight ? '#475569' : '#94a3b8';
    const gridColor = isLight ? 'rgba(0, 0, 0, 0.05)' : 'rgba(255, 255, 255, 0.05)';
    const zeroLineColor = isLight ? 'rgba(0, 0, 0, 0.2)' : 'rgba(255, 255, 255, 0.2)';

    const labels = monthlyChartData.monthlyStats.map(m => m.monthName);
    const incomeData = monthlyChartData.monthlyStats.map(m => m.income);
    const outcomeData = monthlyChartData.monthlyStats.map(m => m.outcome);
    const netData = monthlyChartData.monthlyStats.map(m => m.net);

    // Dynamic bar colors with highlight on current active month
    const incomeColors = monthlyChartData.monthlyStats.map((_, i) =>
      timeframeMode === 'monthly' && i === selectedMonth ? '#059669' : '#10b981'
    );
    const outcomeColors = monthlyChartData.monthlyStats.map((_, i) =>
      timeframeMode === 'monthly' && i === selectedMonth ? '#e11d48' : '#f43f5e'
    );

    const comboConfig = {
      data: {
        labels,
        datasets: [
          {
            type: 'bar',
            label: 'Total Income (Inflow)',
            data: incomeData,
            backgroundColor: incomeColors,
            borderColor: timeframeMode === 'monthly' ? '#10b981' : 'transparent',
            borderWidth: timeframeMode === 'monthly' ? 1.5 : 0,
            borderRadius: 6,
            order: 2,
            barPercentage: 0.7,
            categoryPercentage: 0.8
          },
          {
            type: 'bar',
            label: 'Total Outcome (Outflow)',
            data: outcomeData,
            backgroundColor: outcomeColors,
            borderColor: timeframeMode === 'monthly' ? '#f43f5e' : 'transparent',
            borderWidth: timeframeMode === 'monthly' ? 1.5 : 0,
            borderRadius: 6,
            order: 3,
            barPercentage: 0.7,
            categoryPercentage: 0.8
          },
          {
            type: 'line',
            label: 'Net Cash Flow',
            data: netData,
            borderColor: '#6366f1',
            backgroundColor: 'rgba(99, 102, 241, 0.12)',
            borderWidth: 3,
            pointBackgroundColor: '#6366f1',
            pointBorderColor: '#ffffff',
            pointBorderWidth: 2,
            pointRadius: (ctx) => (timeframeMode === 'monthly' && ctx.dataIndex === selectedMonth ? 7 : 4),
            pointHoverRadius: 8,
            tension: 0.35,
            fill: false,
            order: 1
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: {
          mode: 'index',
          intersect: false
        },
        plugins: {
          legend: {
            position: 'top',
            align: 'end',
            labels: {
              color: textColor,
              font: { family: 'Plus Jakarta Sans', size: 12, weight: '600' },
              padding: 16,
              usePointStyle: true,
              pointStyle: 'circle'
            }
          },
          tooltip: {
            backgroundColor: isLight ? 'rgba(255, 255, 255, 0.95)' : 'rgba(15, 19, 34, 0.95)',
            titleColor: isLight ? '#0f172a' : '#f8fafc',
            bodyColor: isLight ? '#334155' : '#cbd5e1',
            borderColor: isLight ? 'rgba(0,0,0,0.1)' : 'rgba(255,255,255,0.1)',
            borderWidth: 1,
            padding: 12,
            boxPadding: 6,
            cornerRadius: 8,
            titleFont: { family: 'Plus Jakarta Sans', size: 13, weight: '700' },
            bodyFont: { family: 'Plus Jakarta Sans', size: 12 },
            callbacks: {
              title: (items) => {
                if (!items.length) return '';
                const idx = items[0].dataIndex;
                return `${monthsList[idx]} ${selectedYear}`;
              },
              label: (context) => {
                const label = context.dataset.label || '';
                const val = context.parsed.y;
                return ` ${label}: ${formatCurrency(val, settings.currency)}`;
              }
            }
          }
        },
        scales: {
          x: {
            ticks: {
              color: textColor,
              font: { family: 'Plus Jakarta Sans', size: 11, weight: '500' }
            },
            grid: {
              color: gridColor,
              drawBorder: false
            }
          },
          y: {
            ticks: {
              color: textColor,
              font: { family: 'Plus Jakarta Sans', size: 11 },
              callback: (val) => {
                const sym = currencySymbols[settings?.currency || 'USD'] || '$';
                if (Math.abs(val) >= 1000000) {
                  return `${sym} ${(val / 1000000).toFixed(1)}M`;
                }
                if (Math.abs(val) >= 1000) {
                  return `${sym} ${(val / 1000).toFixed(0)}k`;
                }
                return `${sym} ${val}`;
              }
            },
            grid: {
              color: (context) => (context.tick.value === 0 ? zeroLineColor : gridColor),
              drawBorder: false
            }
          }
        }
      }
    };

    chartInstanceRef.current = new Chart(ctx, comboConfig);

    return () => {
      if (chartInstanceRef.current) {
        chartInstanceRef.current.destroy();
        chartInstanceRef.current = null;
      }
    };
  }, [monthlyChartData, settings?.theme, settings?.currency, timeframeMode, selectedMonth, selectedYear]);

  // Selected account meta
  const currentAccount = useMemo(() => {
    if (selectedAccountId === 'all') {
      return {
        id: 'all',
        bankName: 'All Bank Accounts',
        accountName: 'Consolidated Portfolio',
        accountNumber: 'Cross-Account Overview',
        accountType: 'Multi-Account',
        color: 'linear-gradient(135deg, #4f46e5 0%, #7c3aed 100%)',
        status: 'Active',
        balance: accounts.reduce((sum, a) => sum + (a.balance || 0), 0)
      };
    }
    return accounts.find(a => a.id === selectedAccountId) || accounts[0] || {};
  }, [accounts, selectedAccountId]);

  // Time navigation helpers
  const handlePrevPeriod = () => {
    if (timeframeMode === 'monthly') {
      if (selectedMonth === 0) {
        setSelectedMonth(11);
        setSelectedYear(prev => prev - 1);
      } else {
        setSelectedMonth(prev => prev - 1);
      }
    } else {
      setSelectedYear(prev => prev - 1);
    }
  };

  const handleNextPeriod = () => {
    if (timeframeMode === 'monthly') {
      if (selectedMonth === 11) {
        setSelectedMonth(0);
        setSelectedYear(prev => prev + 1);
      } else {
        setSelectedMonth(prev => prev + 1);
      }
    } else {
      setSelectedYear(prev => prev + 1);
    }
  };

  return (
    <div className="page active" style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      {/* Page Header */}
      <div className="page-header">
        <div className="header-title">
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <h1>Bank Account Analysis</h1>
            <span style={{
              background: 'rgba(99, 102, 241, 0.15)',
              color: '#818cf8',
              padding: '4px 10px',
              borderRadius: '20px',
              fontSize: '0.75rem',
              fontWeight: 700,
              textTransform: 'uppercase',
              letterSpacing: '0.05em',
              border: '1px solid rgba(99, 102, 241, 0.3)'
            }}>
              Income vs Outcome
            </span>
          </div>
          <p>Analyze transaction ledgers, inflow vs outflow performance, and monthly combo trajectories.</p>
        </div>

        {/* Global Timeframe Controls in Header */}
        <div className="header-actions" style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          {/* Mode Switcher */}
          <div style={{
            display: 'inline-flex',
            background: 'var(--bg-secondary)',
            border: '1px solid var(--border-color)',
            borderRadius: '12px',
            padding: '4px'
          }}>
            <button
              type="button"
              className={`btn btn-sm ${timeframeMode === 'monthly' ? 'btn-primary' : 'btn-secondary'}`}
              style={{
                border: 'none',
                borderRadius: '8px',
                padding: '6px 14px',
                fontSize: '0.82rem',
                fontWeight: 600
              }}
              onClick={() => setTimeframeMode('monthly')}
            >
              Monthly
            </button>
            <button
              type="button"
              className={`btn btn-sm ${timeframeMode === 'yearly' ? 'btn-primary' : 'btn-secondary'}`}
              style={{
                border: 'none',
                borderRadius: '8px',
                padding: '6px 14px',
                fontSize: '0.82rem',
                fontWeight: 600
              }}
              onClick={() => setTimeframeMode('yearly')}
            >
              Yearly
            </button>
          </div>

          {/* Time Picker Controls */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={handlePrevPeriod}
              title={timeframeMode === 'monthly' ? 'Previous Month' : 'Previous Year'}
              style={{ padding: '8px 12px', borderRadius: '10px' }}
            >
              <svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" fill="none" strokeWidth="2.5"><polyline points="15 18 9 12 15 6" /></svg>
            </button>

            {timeframeMode === 'monthly' && (
              <select
                className="input-ctrl"
                value={selectedMonth}
                onChange={e => setSelectedMonth(parseInt(e.target.value, 10))}
                style={{ width: '130px', padding: '8px 12px', fontSize: '0.85rem', fontWeight: 600 }}
              >
                {monthsList.map((m, idx) => (
                  <option key={m} value={idx}>{m}</option>
                ))}
              </select>
            )}

            <select
              className="input-ctrl"
              value={selectedYear}
              onChange={e => setSelectedYear(parseInt(e.target.value, 10))}
              style={{ width: '90px', padding: '8px 12px', fontSize: '0.85rem', fontWeight: 600 }}
            >
              {availableYears.map(y => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>

            <button
              type="button"
              className="btn btn-secondary"
              onClick={handleNextPeriod}
              title={timeframeMode === 'monthly' ? 'Next Month' : 'Next Year'}
              style={{ padding: '8px 12px', borderRadius: '10px' }}
            >
              <svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" fill="none" strokeWidth="2.5"><polyline points="9 18 15 12 9 6" /></svg>
            </button>
          </div>
        </div>
      </div>

      {/* Account Selection Banner */}
      <div className="panel" style={{ padding: '20px 24px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div style={{
              width: '40px',
              height: '40px',
              borderRadius: '10px',
              background: currentAccount.color || '#4f46e5',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#fff',
              fontWeight: 800,
              fontSize: '1rem',
              boxShadow: '0 4px 12px rgba(0,0,0,0.25)'
            }}>
              <svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" fill="none" strokeWidth="2"><rect x="2" y="5" width="20" height="14" rx="2" /><line x1="2" y1="10" x2="22" y2="10" /></svg>
            </div>
            <div>
              <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                Selected Account
              </div>
              <div style={{ fontSize: '1.25rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                {currentAccount.bankName} • <span style={{ opacity: 0.85, fontWeight: 500 }}>{currentAccount.accountName}</span>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>
                {selectedAccountId === 'all' ? 'Total Combined Ledger Balance' : 'Account Current Balance'}
              </div>
              <div style={{ fontSize: '1.35rem', fontWeight: 800, color: '#3b82f6' }}>
                {formatCurrency(currentAccount.balance, settings?.currency)}
              </div>
            </div>

            {currentAccount.accountNumber && (
              <div style={{
                background: 'rgba(255, 255, 255, 0.05)',
                border: '1px solid var(--border-color)',
                borderRadius: '8px',
                padding: '6px 12px',
                fontSize: '0.8rem',
                fontFamily: 'monospace',
                color: 'var(--text-secondary)'
              }}>
                A/C: {currentAccount.accountNumber}
              </div>
            )}
          </div>
        </div>

        {/* Account Selector Interactive Pills */}
        <div style={{ display: 'flex', gap: '8px', overflowX: 'auto', paddingBottom: '4px', scrollbarWidth: 'thin' }}>
          <button
            type="button"
            onClick={() => setSelectedAccountId('all')}
            style={{
              padding: '8px 16px',
              borderRadius: '10px',
              border: selectedAccountId === 'all' ? '2px solid #6366f1' : '1px solid var(--border-color)',
              background: selectedAccountId === 'all' ? 'rgba(99, 102, 241, 0.15)' : 'rgba(255, 255, 255, 0.02)',
              color: selectedAccountId === 'all' ? '#fff' : 'var(--text-secondary)',
              cursor: 'pointer',
              fontWeight: 600,
              fontSize: '0.85rem',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              transition: 'all 0.2s ease',
              whiteSpace: 'nowrap'
            }}
          >
            <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: '#6366f1' }}></span>
            All Accounts
          </button>

          {accounts.map(acc => {
            const isSelected = selectedAccountId === acc.id;
            return (
              <button
                key={acc.id}
                type="button"
                onClick={() => setSelectedAccountId(acc.id)}
                style={{
                  padding: '8px 16px',
                  borderRadius: '10px',
                  border: isSelected ? '2px solid #6366f1' : '1px solid var(--border-color)',
                  background: isSelected ? 'rgba(99, 102, 241, 0.15)' : 'rgba(255, 255, 255, 0.02)',
                  color: isSelected ? '#fff' : 'var(--text-secondary)',
                  cursor: 'pointer',
                  fontWeight: 600,
                  fontSize: '0.85rem',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px',
                  transition: 'all 0.2s ease',
                  whiteSpace: 'nowrap'
                }}
              >
                <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: acc.color || '#4f46e5' }}></span>
                <span>{acc.bankName}</span>
                <span style={{ opacity: 0.6, fontSize: '0.75rem', fontWeight: 500 }}>
                  ({formatCurrency(acc.balance, settings?.currency)})
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 4 Stat Cards: Inflow & Outflow Separated */}
      <div className="grid-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))' }}>
        {/* Total Inflow (Income) Card */}
        <div className="panel stat-card" style={{ borderLeft: '4px solid #10b981' }}>
          <div className="stat-info">
            <span className="stat-label">Total Income (Inflow)</span>
            <span className="stat-value" style={{ color: '#10b981' }}>
              +{formatCurrency(periodTotals.income, settings?.currency)}
            </span>
            <span className="stat-trend up" style={{ color: '#10b981' }}>
              <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" fill="none" strokeWidth="2.5"><polyline points="18 15 12 9 6 15" /></svg>
              {periodTotals.incomeCount} transaction{periodTotals.incomeCount !== 1 ? 's' : ''} in {timeframeMode === 'monthly' ? monthsList[selectedMonth] : selectedYear}
            </span>
          </div>
          <div className="stat-icon" style={{ background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)' }}>
            <svg viewBox="0 0 24 24" width="22" height="22" stroke="currentColor" fill="none" strokeWidth="2.5">
              <line x1="12" y1="19" x2="12" y2="5" />
              <polyline points="5 12 12 5 19 12" />
            </svg>
          </div>
        </div>

        {/* Total Outflow (Outcome) Card */}
        <div className="panel stat-card" style={{ borderLeft: '4px solid #f43f5e' }}>
          <div className="stat-info">
            <span className="stat-label">Total Outcome (Outflow)</span>
            <span className="stat-value" style={{ color: '#f43f5e' }}>
              -{formatCurrency(periodTotals.outcome, settings?.currency)}
            </span>
            <span className="stat-trend down" style={{ color: '#f43f5e' }}>
              <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" fill="none" strokeWidth="2.5"><polyline points="6 9 12 15 18 9" /></svg>
              {periodTotals.outcomeCount} transaction{periodTotals.outcomeCount !== 1 ? 's' : ''} in {timeframeMode === 'monthly' ? monthsList[selectedMonth] : selectedYear}
            </span>
          </div>
          <div className="stat-icon" style={{ background: 'linear-gradient(135deg, #f43f5e 0%, #e11d48 100%)' }}>
            <svg viewBox="0 0 24 24" width="22" height="22" stroke="currentColor" fill="none" strokeWidth="2.5">
              <line x1="12" y1="5" x2="12" y2="19" />
              <polyline points="19 12 12 19 5 12" />
            </svg>
          </div>
        </div>

        {/* Net Cash Flow (Margin) Card */}
        <div className="panel stat-card" style={{ borderLeft: `4px solid ${periodTotals.net >= 0 ? '#3b82f6' : '#f59e0b'}` }}>
          <div className="stat-info">
            <span className="stat-label">Net Cash Flow</span>
            <span className="stat-value" style={{ color: periodTotals.net >= 0 ? '#34d399' : '#fb7185' }}>
              {periodTotals.net >= 0 ? '+' : ''}{formatCurrency(periodTotals.net, settings?.currency)}
            </span>
            <span className="stat-trend" style={{ color: periodTotals.net >= 0 ? '#34d399' : '#fb7185' }}>
              {periodTotals.income > 0 ? `${periodTotals.savingsRate}% net margin` : 'Net flow balance'}
            </span>
          </div>
          <div className="stat-icon" style={{ background: periodTotals.net >= 0 ? 'linear-gradient(135deg, #3b82f6 0%, #2563eb 100%)' : 'linear-gradient(135deg, #f59e0b 0%, #d97706 100%)' }}>
            <svg viewBox="0 0 24 24" width="22" height="22" stroke="currentColor" fill="none" strokeWidth="2.5">
              <path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
            </svg>
          </div>
        </div>

        {/* Activity & Turnaround Card */}
        <div className="panel stat-card">
          <div className="stat-info">
            <span className="stat-label">Period Activity</span>
            <span className="stat-value" style={{ color: 'var(--text-primary)' }}>
              {periodTotals.totalCount} <span style={{ fontSize: '1rem', fontWeight: 500, color: 'var(--text-secondary)' }}>Txns</span>
            </span>
            <span className="stat-trend" style={{ color: 'var(--text-secondary)' }}>
              Volume: {formatCurrency(periodTotals.totalVolume, settings?.currency)}
            </span>
          </div>
          <div className="stat-icon" style={{ background: 'linear-gradient(135deg, #7c3aed 0%, #8b5cf6 100%)' }}>
            <svg viewBox="0 0 24 24" width="22" height="22" stroke="currentColor" fill="none" strokeWidth="2">
              <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
            </svg>
          </div>
        </div>
      </div>

      {/* Transaction Breakdown Table for Selected Period */}
      <div className="panel">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '16px' }}>
          <div>
            <h2 style={{ fontSize: '1.2rem', fontWeight: 700 }}>
              Transaction Ledger Breakdown
            </h2>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginTop: '2px' }}>
              Showing {displayedTableTransactions.length} transaction{displayedTableTransactions.length !== 1 ? 's' : ''} for {timeframeMode === 'monthly' ? `${monthsList[selectedMonth]} ${selectedYear}` : `Year ${selectedYear}`}
            </p>
          </div>

          {/* Filters within table */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
            <div style={{ position: 'relative' }}>
              <input
                type="text"
                className="input-ctrl"
                placeholder="Search category, payee..."
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                style={{ width: '210px', padding: '7px 12px', fontSize: '0.85rem' }}
              />
            </div>

            <select
              className="input-ctrl"
              value={typeFilter}
              onChange={e => setTypeFilter(e.target.value)}
              style={{ width: '140px', padding: '7px 12px', fontSize: '0.85rem' }}
            >
              <option value="all">All Flows</option>
              <option value="income">Income Only (+)</option>
              <option value="outcome">Outcome Only (-)</option>
            </select>
          </div>
        </div>

        <div className="table-container" style={{ maxHeight: '380px', overflowY: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th>Date</th>
                <th>Type</th>
                <th>Category</th>
                <th>Payee / Description</th>
                <th style={{ textAlign: 'right', color: '#10b981' }}>Income (Inflow)</th>
                <th style={{ textAlign: 'right', color: '#f43f5e' }}>Outcome (Outflow)</th>
                <th style={{ textAlign: 'right' }}>Running Balance</th>
              </tr>
            </thead>
            <tbody>
              {displayedTableTransactions.map(tx => {
                const sym = currencySymbols[settings?.currency || 'USD'] || '$';
                return (
                  <tr
                    key={tx.id || `${tx.date}-${tx.originalIndex}`}
                    onClick={() => setSelectedTx(tx)}
                    style={{ cursor: 'pointer' }}
                    title="Click to view detailed transaction breakdown"
                  >
                    <td style={{ fontFamily: 'monospace', fontSize: '0.85rem' }}>{tx.date}</td>
                    <td>
                      <span className={`badge ${tx.type === 'Online/Account cash transfer' ? 'badge-transfer' : (tx.isOutflow ? 'badge-expense' : 'badge-income')}`}>
                        {tx.type}
                      </span>
                    </td>
                    <td style={{ fontWeight: 500 }}>{tx.category}</td>
                    <td style={{ maxWidth: '240px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{tx.payee || 'N/A'}</span>
                      {tx.description && (
                        <span style={{ color: 'var(--text-secondary)', marginLeft: '6px', fontSize: '0.8rem' }}>
                          — {tx.description}
                        </span>
                      )}
                    </td>
                    <td style={{ textAlign: 'right', color: '#10b981', fontWeight: 700 }}>
                      {tx.isInflow ? `+${sym} ${tx.amount.toLocaleString(undefined, { minimumFractionDigits: 2 })}` : '-'}
                    </td>
                    <td style={{ textAlign: 'right', color: '#f43f5e', fontWeight: 700 }}>
                      {tx.isOutflow ? `-${sym} ${tx.amount.toLocaleString(undefined, { minimumFractionDigits: 2 })}` : '-'}
                    </td>
                    <td style={{ textAlign: 'right', fontWeight: 700 }}>
                      {formatCurrency(tx.runningBalance, settings?.currency)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {displayedTableTransactions.length === 0 && (
            <div className="empty-state" style={{ padding: '36px 20px' }}>
              <svg viewBox="0 0 24 24" width="48" height="48" stroke="currentColor" fill="none" strokeWidth="1.5">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
              <div className="empty-state-text" style={{ marginTop: '12px' }}>
                No transactions recorded for the selected account during this timeframe.
              </div>
            </div>
          )}
        </div>
      </div>

      {/* COMBO CHART: Monthly Details In The Bottom */}
      <div className="panel" style={{ marginTop: '8px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '18px', flexWrap: 'wrap', gap: '12px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <h2 style={{ fontSize: '1.25rem', fontWeight: 700 }}>
                Monthly Performance Combo Chart
              </h2>
              <span style={{
                background: 'rgba(59, 130, 246, 0.12)',
                color: '#60a5fa',
                padding: '2px 8px',
                borderRadius: '6px',
                fontSize: '0.72rem',
                fontWeight: 700
              }}>
                Year {selectedYear}
              </span>
            </div>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginTop: '2px' }}>
              Dual-bar inflow vs outflow comparison combined with net savings trajectory line across all 12 calendar months.
            </p>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '16px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '16px', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ width: '10px', height: '10px', borderRadius: '3px', background: '#10b981' }}></span>
                Income Bar
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ width: '10px', height: '10px', borderRadius: '3px', background: '#f43f5e' }}></span>
                Outcome Bar
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ width: '12px', height: '3px', borderRadius: '2px', background: '#6366f1' }}></span>
                Net Cash Flow Line
              </span>
            </div>
          </div>
        </div>

        {/* Combo Chart Canvas */}
        <div style={{ height: '330px', position: 'relative', width: '100%' }}>
          <canvas ref={comboChartRef} />
        </div>

        {/* Bottom Monthly Insights Bar */}
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
          gap: '12px',
          marginTop: '20px',
          paddingTop: '16px',
          borderTop: '1px solid var(--border-color)'
        }}>
          <div style={{ background: 'rgba(255, 255, 255, 0.02)', padding: '12px 16px', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
            <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Peak Income Month</div>
            <div style={{ fontSize: '1rem', fontWeight: 700, color: '#10b981', marginTop: '4px' }}>
              {monthsList[monthlyChartData.peakIncomeMonth.monthIdx]}: {formatCurrency(monthlyChartData.peakIncomeMonth.income, settings?.currency)}
            </div>
          </div>

          <div style={{ background: 'rgba(255, 255, 255, 0.02)', padding: '12px 16px', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
            <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Peak Outcome Month</div>
            <div style={{ fontSize: '1rem', fontWeight: 700, color: '#f43f5e', marginTop: '4px' }}>
              {monthsList[monthlyChartData.peakOutcomeMonth.monthIdx]}: {formatCurrency(monthlyChartData.peakOutcomeMonth.outcome, settings?.currency)}
            </div>
          </div>

          <div style={{ background: 'rgba(255, 255, 255, 0.02)', padding: '12px 16px', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
            <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Average Monthly Income</div>
            <div style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--text-primary)', marginTop: '4px' }}>
              {formatCurrency(monthlyChartData.avgMonthlyIncome, settings?.currency)}
            </div>
          </div>

          <div style={{ background: 'rgba(255, 255, 255, 0.02)', padding: '12px 16px', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
            <div style={{ fontSize: '0.72rem', color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>Annual Net Flow</div>
            <div style={{ fontSize: '1rem', fontWeight: 700, color: monthlyChartData.annualNet >= 0 ? '#34d399' : '#f87171', marginTop: '4px' }}>
              {monthlyChartData.annualNet >= 0 ? '+' : ''}{formatCurrency(monthlyChartData.annualNet, settings?.currency)}
            </div>
          </div>
        </div>
      </div>

      {/* TRANSACTION INSPECTION MODAL */}
      <Modal isOpen={!!selectedTx} onClose={() => setSelectedTx(null)} title="Transaction Details">
        {selectedTx && (() => {
          const sourceAcc = accounts.find(a => a.id === selectedTx.bankId);
          const targetAcc = accounts.find(a => a.id === selectedTx.targetBankId);
          const isOutflow = ['Expense', 'Withdrawal', 'online payment', 'Online Payment', 'Online/Account cash transfer', 'Bill & Payment'].includes(selectedTx.type) && selectedTx.bankId === sourceAcc?.id;
          const salaryRec = findSalaryRecord(selectedTx);

          return (
            <div>
              <div className="modal-body" style={{ maxHeight: '60vh', overflowY: 'auto' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '20px' }}>
                  <div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Date</div>
                    <div style={{ fontWeight: 600, fontSize: '0.95rem', marginTop: '2px' }}>{selectedTx.date}</div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Payment Type</div>
                    <div style={{ marginTop: '2px' }}>
                      <span className={`badge ${selectedTx.type === 'Online/Account cash transfer' ? 'badge-transfer' : (isOutflow ? 'badge-expense' : 'badge-income')}`} style={{ fontSize: '0.85rem' }}>{selectedTx.type}</span>
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Bank Account</div>
                    <div style={{ fontWeight: 600, fontSize: '0.95rem', marginTop: '2px' }}>
                      {selectedTx.type === 'Online/Account cash transfer' ? (
                        <span>From {sourceAcc ? sourceAcc.bankName : 'Unknown'} to {targetAcc ? targetAcc.bankName : 'Unknown'}</span>
                      ) : (
                        sourceAcc ? sourceAcc.bankName : 'Unknown'
                      )}
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Category</div>
                    <div style={{ fontWeight: 600, fontSize: '0.95rem', marginTop: '2px' }}>{selectedTx.category}</div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Payee / Recipient</div>
                    <div style={{ fontWeight: 600, fontSize: '0.95rem', marginTop: '2px' }}>{selectedTx.payee || 'N/A'}</div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Transaction Amount</div>
                    <div style={{ fontWeight: 800, fontSize: '1.2rem', color: selectedTx.type === 'Online/Account cash transfer' ? '#6366f1' : (isOutflow ? '#f43f5e' : '#10b981'), marginTop: '2px' }}>
                      {isOutflow ? '-' : '+'}{formatCurrency(selectedTx.amount, settings?.currency)}
                    </div>
                  </div>
                </div>

                <div style={{ marginBottom: '20px' }}>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Description</div>
                  <div style={{ background: 'rgba(255, 255, 255, 0.02)', border: '1px solid var(--border-color)', borderRadius: '8px', padding: '12px', marginTop: '4px', fontStyle: 'italic', fontSize: '0.95rem' }}>
                    {selectedTx.description || 'No description provided.'}
                  </div>
                </div>

                {selectedTx.imagePath && (
                  <div style={{ borderTop: '1px solid var(--border-color)', paddingTop: '20px', marginTop: '20px' }}>
                    <h3 style={{ fontSize: '0.9rem', fontWeight: 700, color: 'var(--text-primary)', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" fill="none" strokeWidth="2"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
                      Attached Receipt / Invoice
                    </h3>
                    {selectedTxImageBase64 ? (
                      <div style={{ position: 'relative', borderRadius: '8px', overflow: 'hidden', border: '1px solid var(--border-color)', background: 'rgba(0,0,0,0.2)', padding: '10px' }}>
                        <img 
                          src={selectedTxImageBase64} 
                          alt="Transaction attachment" 
                          style={{ width: '100%', maxHeight: '300px', objectFit: 'contain', display: 'block', cursor: 'pointer', borderRadius: '4px' }}
                          onClick={() => handleOpenImage(selectedTx.imagePath)}
                          title="Click to open image in system viewer"
                        />
                      </div>
                    ) : (
                      <div style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>Loading attachment image...</div>
                    )}
                  </div>
                )}

                {salaryRec && (
                  <div style={{ borderTop: '1px solid var(--border-color)', paddingTop: '20px', marginTop: '20px' }}>
                    <h3 style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--text-primary)', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" fill="none" strokeWidth="2"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"/></svg>
                      Linked Salary Paystub Breakdown
                    </h3>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', fontSize: '0.85rem' }}>
                      <div><strong>Company:</strong> {salaryRec.company}</div>
                      <div><strong>Position:</strong> {salaryRec.position}</div>
                      <div><strong>Pay Period:</strong> {salaryRec.month} {salaryRec.year}</div>
                      <div><strong>Net Salary:</strong> {formatCurrency(salaryRec.netSalary, settings?.currency)}</div>
                    </div>
                  </div>
                )}
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setSelectedTx(null)}>Close</button>
              </div>
            </div>
          );
        })()}
      </Modal>
    </div>
  );
}
