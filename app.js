/**
 * AURA WEALTH - CORE APPLICATION LOGIC (ES6)
 * Sistema de Controle Financeiro & Cartões de Crédito Inteligente
 * 100% Integrado ao Supabase (PostgreSQL + RLS + Auth)
 * Com lançamentos manuais, controle de faturas/limites e FinAI Parcelamento
 */

// =============================================================================
// 1. SUPABASE CLIENT & SEGURANÇA
// =============================================================================
const SUPABASE_URL = 'https://ryavbupwrpvdovctteef.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_ZlAA4-NQ2mJrL8YNh88cYA_Rp2u6pKQ';

const supabaseClient = (typeof window !== 'undefined' && window.supabase && typeof window.supabase.createClient === 'function')
  ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
  : null;

function escapeHTML(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function getDaysRemainingInMonth() {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth();
  const lastDay = new Date(year, month + 1, 0).getDate();
  const currentDay = now.getDate();
  return Math.max(1, lastDay - currentDay + 1);
}

// =============================================================================
// 2. ESTADO INICIAL REAL (MULTI-CARTÕES & DATAS IMPORTANTES)
// =============================================================================
const DEFAULT_FINANCIAL_STATE = {
  user: {
    id: null,
    email: '',
    name: 'Meu Perfil',
    role: 'MEMBRO AURA',
    avatar: 'MP',
    monthlyGrossIncome: 0.00,
    monthlyNetIncome: 0.00,
    salaryDay: 5,
    fixedExpensesDay: 10,
    workHoursPerMonth: 160,
    hourlyWage: 0.00,
    geminiApiKey: ''
  },
  accounts: [
    { id: 'acc_checking', name: 'Conta Corrente', type: 'CHECKING', balance: 0.00, dotClass: 'nu' },
    { id: 'acc_invest', name: 'Investimentos & Poupança', type: 'INVESTMENT', balance: 0.00, dotClass: 'inter' }
  ],
  cards: [],
  fixedExpenses: [],
  transactions: [],
  leaks: [],
  forecast: {
    daysRemaining: getDaysRemainingInMonth(),
    projectedClosingBalance: 0.00,
    safeDailySpend: 0.00,
    inflowTotal: 0.00,
    outflowTotal: 0.00,
    fixedTotal: 0.00
  }
};

// =============================================================================
// 3. REACTIVE STORE MANAGER
// =============================================================================
class AuraStore {
  constructor() {
    this.state = JSON.parse(JSON.stringify(DEFAULT_FINANCIAL_STATE));
    this.loadFromStorage();
    this.recalculateForecast();
  }

  loadFromStorage() {
    try {
      // Limpa chave legada com possíveis dados fictícios antigos
      localStorage.removeItem('aura_wealth_state');
      const saved = localStorage.getItem('aura_wealth_real_state');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && typeof parsed === 'object') {
          if (parsed.user) this.state.user = Object.assign({}, this.state.user, parsed.user);
          if (Array.isArray(parsed.accounts) && parsed.accounts.length > 0) this.state.accounts = parsed.accounts;
          if (Array.isArray(parsed.cards)) this.state.cards = parsed.cards;
          if (Array.isArray(parsed.fixedExpenses)) this.state.fixedExpenses = parsed.fixedExpenses;
          if (Array.isArray(parsed.transactions)) this.state.transactions = parsed.transactions;
        }
      }
    } catch (e) {
      console.warn('Erro ao restaurar dados do armazenamento local:', e);
    }
  }

  persist() {
    try {
      localStorage.setItem('aura_wealth_real_state', JSON.stringify({
        user: this.state.user,
        accounts: this.state.accounts,
        cards: this.state.cards,
        fixedExpenses: this.state.fixedExpenses,
        transactions: this.state.transactions
      }));
    } catch (e) {
      console.warn('Erro ao salvar no localStorage:', e);
    }
  }

  reset() {
    this.state = JSON.parse(JSON.stringify(DEFAULT_FINANCIAL_STATE));
    try { localStorage.removeItem('aura_wealth_real_state'); } catch (e) {}
  }

  addTransaction(tx) {
    this.state.transactions.unshift(tx);
    
    // Se for compra no cartão de crédito: aumenta a fatura atual do cartão
    if (tx.accountType === 'CREDIT_CARD') {
      const card = this.state.cards.find(c => c.name === tx.account || c.id === tx.cardId);
      if (card) {
        card.balance = (parseFloat(card.balance) || 0) + Math.abs(tx.amount);
      }
    } else {
      // Se for conta corrente ou investimentos
      const acc = this.state.accounts.find(a => a.name === tx.account || a.id === tx.cardId);
      if (acc) {
        acc.balance = (parseFloat(acc.balance) || 0) + tx.amount;
      }
    }

    this.recalculateForecast();
    this.persist();
  }

  addFixedExpense(item) {
    if (!this.state.fixedExpenses) this.state.fixedExpenses = [];
    this.state.fixedExpenses.push(item);
    this.recalculateForecast();
    this.persist();
  }

  removeFixedExpense(id) {
    if (!this.state.fixedExpenses) return;
    this.state.fixedExpenses = this.state.fixedExpenses.filter(f => f.id !== id);
    this.recalculateForecast();
    this.persist();
  }

  recalculateForecast() {
    const checkingBalance = (this.state.accounts || [])
      .filter(a => a.type === 'CHECKING' || a.type === 'INVESTMENT')
      .reduce((sum, a) => sum + (parseFloat(a.balance) || 0), 0);

    const totalInvoices = (this.state.cards || []).reduce((sum, c) => sum + (parseFloat(c.balance) || 0), 0);
    const totalFixed = (this.state.fixedExpenses || []).reduce((sum, f) => sum + (parseFloat(f.amount) || 0), 0);

    this.state.forecast.fixedTotal = totalFixed;

    // Patrimônio líquido disponível = saldo líquido em conta - faturas acumuladas de cartão
    const totalLiquid = checkingBalance - totalInvoices;
    const days = getDaysRemainingInMonth();
    this.state.forecast.daysRemaining = days;

    // Entradas e saídas reais
    let inflow = 0;
    let outflow = 0;
    const now = new Date();
    const currentMonth = now.getMonth();
    const currentYear = now.getFullYear();

    (this.state.transactions || []).forEach(t => {
      const amt = Math.abs(parseFloat(t.amount) || 0);
      const txDate = t.date ? new Date(t.date) : new Date();
      if (txDate.getMonth() === currentMonth && txDate.getFullYear() === currentYear) {
        if (t.direction === 'INFLOW' || parseFloat(t.amount) > 0) {
          inflow += amt;
        } else {
          outflow += amt;
        }
      }
    });

    this.state.forecast.inflowTotal = inflow;
    this.state.forecast.outflowTotal = outflow;

    const monthlyNet = parseFloat(this.state.user.monthlyNetIncome) || 0;
    let remainingBudget = 0;
    if (monthlyNet > 0) {
      // Orçamento considera renda líquida deduzindo saídas realizadas e despesas fixas compromissadas
      remainingBudget = Math.max(0, monthlyNet - outflow - totalFixed);
    } else {
      remainingBudget = Math.max(0, totalLiquid - totalFixed);
    }

    const safeDaily = remainingBudget > 0 ? (remainingBudget / days) : 0;
    this.state.forecast.safeDailySpend = parseFloat(safeDaily.toFixed(2));

    const pendingIncome = Math.max(0, monthlyNet - inflow);
    const projectedClosing = totalLiquid + pendingIncome - (safeDaily * days);
    this.state.forecast.projectedClosingBalance = parseFloat(projectedClosing.toFixed(2));
  }
}

// =============================================================================
// 4. UI CONTROLLER & APP ENGINE
// =============================================================================
class AuraApp {
  constructor() {
    this.supabase = supabaseClient;
    this.store = new AuraStore();
    this.authMode = 'login';
    this.currentUser = null;
    this.currentOnboardingStep = 1;

    this.initElements();
    this.bindEvents();
    this.bindAuthEvents();
    this.startClock();

    this.initSession();
  }

  initElements() {
    // Auth Elements
    this.authScreen = document.getElementById('authScreen');
    this.appMainView = document.getElementById('appMainView');
    this.btnAuthTabLogin = document.getElementById('btnAuthTabLogin');
    this.btnAuthTabSignup = document.getElementById('btnAuthTabSignup');
    this.groupSignupName = document.getElementById('groupSignupName');
    this.formAuth = document.getElementById('formAuth');
    this.authName = document.getElementById('authName');
    this.authEmail = document.getElementById('authEmail');
    this.authPassword = document.getElementById('authPassword');
    this.authErrorMessage = document.getElementById('authErrorMessage');
    this.btnSubmitAuth = document.getElementById('btnSubmitAuth');
    this.btnSubmitAuthText = document.getElementById('btnSubmitAuthText');
    this.btnLogoutUser = document.getElementById('btnLogoutUser');
    this.profileEmailSubtitle = document.getElementById('profileEmailSubtitle');

    // Navigation & View Mode
    this.btnViewMobile = document.getElementById('btnViewMobile');
    this.btnViewDesktop = document.getElementById('btnViewDesktop');
    this.viewportWrapper = document.getElementById('viewportWrapper');
    this.navButtons = document.querySelectorAll('.mobile-bottom-nav .nav-btn');
    this.tabPanels = document.querySelectorAll('.tab-panel');

    // Header & Actions
    this.btnHeaderAdd = document.getElementById('btnHeaderAdd');
    this.btnHeaderOnboarding = document.getElementById('btnHeaderOnboarding');
    this.btnNewTransaction = document.getElementById('btnNewTransaction');
    this.btnOpenOnboarding = document.getElementById('btnOpenOnboarding');
    this.btnConfigAI = document.getElementById('btnConfigAI');
    this.btnQuickAddPurchase = document.getElementById('btnQuickAddPurchase');
    this.btnQuickAdjustReal = document.getElementById('btnQuickAdjustReal');

    // Dashboard Cards & Limits Elements
    this.totalLiquidBalance = document.getElementById('totalLiquidBalance');
    this.monthInflowTotal = document.getElementById('monthInflowTotal');
    this.monthOutflowTotal = document.getElementById('monthOutflowTotal');
    this.totalCreditLimit = document.getElementById('totalCreditLimit');
    this.totalCurrentInvoice = document.getElementById('totalCurrentInvoice');
    this.totalAvailableLimit = document.getElementById('totalAvailableLimit');
    this.cardsMiniList = document.getElementById('cardsMiniList');
    this.btnManageCards = document.getElementById('btnManageCards');

    // Despesas Fixas & Recorrentes Dashboard
    this.totalFixedAmount = document.getElementById('totalFixedAmount');
    this.totalFixedCount = document.getElementById('totalFixedCount');
    this.nextFixedDueDate = document.getElementById('nextFixedDueDate');
    this.fixedExpensesMiniList = document.getElementById('fixedExpensesMiniList');
    this.btnManageFixedExpenses = document.getElementById('btnManageFixedExpenses');
    this.btnManageFixedProfile = document.getElementById('btnManageFixedProfile');
    this.profileFixedSummary = document.getElementById('profileFixedSummary');

    // Modal Despesas Fixas
    this.modalFixedExpenses = document.getElementById('modalFixedExpenses');
    this.btnCloseFixedModal = document.getElementById('btnCloseFixedModal');
    this.formNewFixedExpense = document.getElementById('formNewFixedExpense');
    this.fixedName = document.getElementById('fixedName');
    this.fixedAmount = document.getElementById('fixedAmount');
    this.fixedDueDay = document.getElementById('fixedDueDay');
    this.fixedCategory = document.getElementById('fixedCategory');
    this.btnAddFixedExpense = document.getElementById('btnAddFixedExpense');
    this.fixedExpensesListContainer = document.getElementById('fixedExpensesListContainer');
    this.btnDoneFixedExpenses = document.getElementById('btnDoneFixedExpenses');

    // Transactions List
    this.transactionListContainer = document.getElementById('transactionListContainer');

    // Futurômetro Tab
    this.futuroClosingAmount = document.getElementById('futuroClosingAmount');
    this.safeDailyValue = document.getElementById('safeDailyValue');
    this.simulatorSlider = document.getElementById('simulatorSlider');

    // FinAI Tab & Simulator
    this.inputItemName = document.getElementById('inputItemName');
    this.inputItemAmount = document.getElementById('inputItemAmount');
    this.selectPurchaseCard = document.getElementById('selectPurchaseCard');
    this.btnCalculatePurchase = document.getElementById('btnCalculatePurchase');
    this.purchaseResultCard = document.getElementById('purchaseResultCard');
    this.verdictPill = document.getElementById('verdictPill');
    this.aiRecHighlightText = document.getElementById('aiRecHighlightText');
    this.aiRecReasonText = document.getElementById('aiRecReasonText');
    this.installmentsSimTable = document.getElementById('installmentsSimTable');
    this.metricWorkHours = document.getElementById('metricWorkHours');
    this.metricLimitImpact = document.getElementById('metricLimitImpact');
    this.metricDailyImpact = document.getElementById('metricDailyImpact');
    this.rationaleText = document.getElementById('rationaleText');
    this.leakItemsList = document.getElementById('leakItemsList');

    // Profile Tab
    this.profileDisplayName = document.getElementById('profileDisplayName');
    this.profileRoleText = document.getElementById('profileRoleText');
    this.profileAvatarText = document.getElementById('profileAvatarText');
    this.profileCardsSummary = document.getElementById('profileCardsSummary');
    this.btnOpenEditProfile = document.getElementById('btnOpenEditProfile');
    this.btnManageCardsProfile = document.getElementById('btnManageCardsProfile');
    this.btnEditDatesProfile = document.getElementById('btnEditDatesProfile');
    this.btnClearTestData = document.getElementById('btnClearTestData');

    // Modal Nova Compra
    this.modalTransaction = document.getElementById('modalTransaction');
    this.btnCloseTxModal = document.getElementById('btnCloseTxModal');
    this.btnCancelTx = document.getElementById('btnCancelTx');
    this.btnSaveTx = document.getElementById('btnSaveTx');
    this.txDescription = document.getElementById('txDescription');
    this.txAmount = document.getElementById('txAmount');
    this.txCategory = document.getElementById('txCategory');
    this.txAccount = document.getElementById('txAccount');
    this.txDate = document.getElementById('txDate');
    this.planSingle = document.getElementById('planSingle');
    this.planInstallment = document.getElementById('planInstallment');
    this.groupInstallmentCount = document.getElementById('groupInstallmentCount');
    this.txInstallments = document.getElementById('txInstallments');
    this.installmentCalcPreview = document.getElementById('installmentCalcPreview');

    // Modal Onboarding (Wizard 3 Etapas)
    this.modalOnboarding = document.getElementById('modalOnboarding');
    this.btnCloseOnboardingModal = document.getElementById('btnCloseOnboardingModal');
    this.onboardingModalTitle = document.getElementById('onboardingModalTitle');
    this.onboardingModalSub = document.getElementById('onboardingModalSub');
    this.stepPill1 = document.getElementById('stepPill1');
    this.stepPill2 = document.getElementById('stepPill2');
    this.stepPill3 = document.getElementById('stepPill3');
    this.onboardingStep1 = document.getElementById('onboardingStep1');
    this.onboardingStep2 = document.getElementById('onboardingStep2');
    this.onboardingStep3 = document.getElementById('onboardingStep3');
    this.btnNextStep1 = document.getElementById('btnNextStep1');
    this.btnPrevStep2 = document.getElementById('btnPrevStep2');
    this.btnNextStep2 = document.getElementById('btnNextStep2');
    this.btnPrevStep3 = document.getElementById('btnPrevStep3');
    this.btnSaveOnboardingAll = document.getElementById('btnSaveOnboardingAll');
    this.obCardsContainer = document.getElementById('obCardsContainer');
    this.btnAddCardItem = document.getElementById('btnAddCardItem');
    this.obUserName = document.getElementById('obUserName');
    this.obNetIncome = document.getElementById('obNetIncome');
    this.obSalaryDay = document.getElementById('obSalaryDay');
    this.obWorkHours = document.getElementById('obWorkHours');
    this.obFixedExpensesDay = document.getElementById('obFixedExpensesDay');
    this.obCheckingBalance = document.getElementById('obCheckingBalance');
    this.obInvestmentsBalance = document.getElementById('obInvestmentsBalance');

    // Modal AI Config
    this.modalConfigAI = document.getElementById('modalConfigAI');
    this.btnCloseConfigModal = document.getElementById('btnCloseConfigModal');
    this.btnSaveApiKey = document.getElementById('btnSaveApiKey');
    this.btnClearApiKey = document.getElementById('btnClearApiKey');
    this.inputApiKey = document.getElementById('inputApiKey');

    // Modal Confirmação Personalizada
    this.modalConfirm = document.getElementById('modalConfirm');
    this.confirmModalIcon = document.getElementById('confirmModalIcon');
    this.confirmModalTitle = document.getElementById('confirmModalTitle');
    this.confirmModalMessage = document.getElementById('confirmModalMessage');
    this.btnConfirmCancel = document.getElementById('btnConfirmCancel');
    this.btnConfirmOk = document.getElementById('btnConfirmOk');

    // Dynamic Island & Toasts
    this.phoneDynamicIsland = document.querySelector('.phone-dynamic-island');
    this.islandNotification = document.getElementById('islandNotification');
    this.islandText = document.getElementById('islandText');
    this.toastContainer = document.getElementById('toastContainer');
  }

  // ===========================================================================
  // AUTHENTICATION & SUPABASE LIFECYCLE
  // ===========================================================================
  async initSession() {
    if (!this.supabase) {
      this.showAppView();
      this.renderAll();
      return;
    }

    try {
      const { data: { session }, error } = await this.supabase.auth.getSession();
      if (session && session.user) {
        this.currentUser = session.user;
        await this.loadUserData(session.user);
        this.showAppView();
      } else {
        // Se o usuário já cadastrou dados (cartões, despesas, etc.) localmente, mantém no app
        const hasLocalCards = this.store.state.cards && this.store.state.cards.length > 0;
        const hasLocalIncome = this.store.state.user && this.store.state.user.monthlyNetIncome > 0;
        const hasLocalFixed = this.store.state.fixedExpenses && this.store.state.fixedExpenses.length > 0;

        if (hasLocalCards || hasLocalIncome || hasLocalFixed) {
          this.showAppView();
        } else {
          this.showAuthView();
        }
      }

      this.supabase.auth.onAuthStateChange(async (event, session) => {
        if (session && session.user) {
          this.currentUser = session.user;
          await this.loadUserData(session.user);
          this.showAppView();
        } else if (event === 'SIGNED_OUT') {
          this.currentUser = null;
          this.store.reset();
          this.showAuthView();
        }
      });
    } catch (e) {
      console.error('Erro ao verificar sessão Supabase:', e);
      // Fallback offline: se tem dados locais, mostra app
      if (this.store.state.cards && this.store.state.cards.length > 0) {
        this.showAppView();
      } else {
        this.showAuthView();
      }
    }
  }

  showAuthView() {
    if (this.authScreen) this.authScreen.classList.remove('hidden');
    if (this.appMainView) this.appMainView.classList.add('hidden');
  }

  showAppView() {
    if (this.authScreen) this.authScreen.classList.add('hidden');
    if (this.appMainView) this.appMainView.classList.remove('hidden');
    this.renderAll();
  }

  bindAuthEvents() {
    if (this.btnAuthTabLogin) {
      this.btnAuthTabLogin.addEventListener('click', () => {
        this.authMode = 'login';
        this.btnAuthTabLogin.classList.add('active');
        this.btnAuthTabSignup.classList.remove('active');
        if (this.groupSignupName) this.groupSignupName.classList.add('hidden');
        if (this.btnSubmitAuthText) this.btnSubmitAuthText.textContent = 'Entrar no Aura Wealth';
        this.hideAuthError();
      });
    }

    if (this.btnAuthTabSignup) {
      this.btnAuthTabSignup.addEventListener('click', () => {
        this.authMode = 'signup';
        this.btnAuthTabSignup.classList.add('active');
        this.btnAuthTabLogin.classList.remove('active');
        if (this.groupSignupName) this.groupSignupName.classList.remove('hidden');
        if (this.btnSubmitAuthText) this.btnSubmitAuthText.textContent = 'Cadastrar no Aura Wealth';
        this.hideAuthError();
      });
    }

    if (this.formAuth) {
      this.formAuth.addEventListener('submit', (e) => {
        e.preventDefault();
        this.handleAuthSubmit();
      });
    }

    if (this.btnSubmitAuth) {
      this.btnSubmitAuth.addEventListener('click', () => {
        this.handleAuthSubmit();
      });
    }

    if (this.btnLogoutUser) {
      this.btnLogoutUser.addEventListener('click', async () => {
        const confirmed = await this.showConfirmModal({
          title: 'Sair da Conta',
          message: 'Deseja realmente desconectar da sua conta Aura Wealth neste dispositivo?',
          confirmText: 'Sair da Conta',
          icon: 'logout'
        });
        if (!confirmed) return;
        this.store.reset();
        if (this.supabase) {
          await this.supabase.auth.signOut();
        }
        this.showToast('Você saiu da sua conta.');
        this.showAuthView();
      });
    }
  }

  async handleAuthSubmit() {
    const email = (this.authEmail?.value || '').trim();
    const password = (this.authPassword?.value || '').trim();
    const name = (this.authName?.value || '').trim();

    if (!email || !password) {
      this.showAuthError('Por favor, informe e-mail e senha.');
      return;
    }

    if (password.length < 6) {
      this.showAuthError('A senha deve ter no mínimo 6 caracteres.');
      return;
    }

    this.hideAuthError();
    if (this.btnSubmitAuth) this.btnSubmitAuth.disabled = true;
    if (this.btnSubmitAuthText) this.btnSubmitAuthText.textContent = 'Processando...';

    try {
      if (this.authMode === 'login') {
        const { data, error } = await this.supabase.auth.signInWithPassword({ email, password });
        if (error) {
          const msg = error.message.includes('Invalid login credentials')
            ? 'E-mail ou senha incorretos. Verifique e tente novamente.'
            : error.message;
          this.showAuthError(msg);
        } else if (data.session) {
          this.showToast('Login realizado com sucesso! Bem-vindo.');
        }
      } else {
        const displayName = name || 'Membro Aura';
        const { data, error } = await this.supabase.auth.signUp({
          email,
          password,
          options: {
            data: { name: displayName }
          }
        });

        if (error) {
          this.showAuthError(error.message);
        } else if (data.user && !data.session) {
          this.showAuthSuccess('Conta criada com sucesso! Faça login para continuar.');
        } else if (data.session) {
          this.showToast(`Conta criada com sucesso! Bem-vindo, ${displayName.split(' ')[0]}!`);
          this.openOnboardingModal();
        }
      }
    } catch (err) {
      this.showAuthError('Erro de conexão com o servidor. Tente novamente.');
      console.error(err);
    } finally {
      if (this.btnSubmitAuth) this.btnSubmitAuth.disabled = false;
      if (this.btnSubmitAuthText) {
        this.btnSubmitAuthText.textContent = this.authMode === 'login' ? 'Entrar no Aura Wealth' : 'Cadastrar no Aura Wealth';
      }
    }
  }

  showAuthError(msg) {
    if (!this.authErrorMessage) return;
    this.authErrorMessage.className = 'auth-error-msg';
    this.authErrorMessage.textContent = msg;
    this.authErrorMessage.classList.remove('hidden');
  }

  showAuthSuccess(msg) {
    if (!this.authErrorMessage) return;
    this.authErrorMessage.className = 'auth-success-msg';
    this.authErrorMessage.textContent = msg;
    this.authErrorMessage.classList.remove('hidden');
  }

  hideAuthError() {
    if (this.authErrorMessage) {
      this.authErrorMessage.classList.add('hidden');
      this.authErrorMessage.textContent = '';
    }
  }

  // ===========================================================================
  // DATA SYNC WITH SUPABASE
  // ===========================================================================
  async loadUserData(user) {
    if (!this.supabase || !user) return;
    const userId = user.id;
    const userEmail = user.email || '';
    const userMeta = user.user_metadata || {};

    if (this.profileEmailSubtitle) {
      this.profileEmailSubtitle.textContent = userEmail;
    }

    // Se havia dados locais de OUTRO usuário, limpa para não misturar contas
    if (this.store.state.user?.id && this.store.state.user.id !== userId) {
      this.store.reset();
    }

    const prevUser = this.store.state.user || {};
    const prevCards = Array.isArray(this.store.state.cards) ? this.store.state.cards : [];
    const prevAccounts = Array.isArray(this.store.state.accounts) ? this.store.state.accounts : [];

    try {
      // 1. Perfil
      let { data: profile } = await this.supabase
        .from('profiles')
        .select('*')
        .eq('id', userId)
        .maybeSingle();

      if (!profile) {
        const rawName = prevUser.name && prevUser.name !== 'Meu Perfil'
          ? prevUser.name
          : (userMeta.name || userEmail.split('@')[0]);
        const newProfile = {
          id: userId,
          name: rawName,
          role: 'MEMBRO AURA',
          monthly_net_income: prevUser.monthlyNetIncome || 0.00,
          hourly_wage: prevUser.hourlyWage || 0.00
        };
        await this.supabase.from('profiles').insert(newProfile);
        profile = newProfile;
      }

      const userName = profile.name || prevUser.name || 'Membro Aura';
      const parts = userName.split(' ').filter(p => p.length > 0);
      const initials = parts.length > 1
        ? (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
        : userName.substring(0, 2).toUpperCase();

      const dbIncome = parseFloat(profile.monthly_net_income);
      const monthlyNetIncome = (!isNaN(dbIncome) && dbIncome > 0)
        ? dbIncome
        : (parseFloat(prevUser.monthlyNetIncome) || 0);

      const workHours = parseFloat(profile.work_hours_per_month || prevUser.workHoursPerMonth || 160) || 160;
      const dbWage = parseFloat(profile.hourly_wage);
      const hourlyWage = (!isNaN(dbWage) && dbWage > 0)
        ? dbWage
        : (monthlyNetIncome > 0 ? parseFloat((monthlyNetIncome / workHours).toFixed(2)) : (parseFloat(prevUser.hourlyWage) || 0));

      this.store.state.user = {
        id: userId,
        email: userEmail,
        name: userName,
        role: profile.role || prevUser.role || 'MEMBRO AURA',
        avatar: initials,
        monthlyNetIncome: monthlyNetIncome,
        salaryDay: profile.salary_day || prevUser.salaryDay || 5,
        fixedExpensesDay: profile.fixed_expenses_day || prevUser.fixedExpensesDay || 10,
        workHoursPerMonth: workHours,
        hourlyWage: hourlyWage,
        geminiApiKey: prevUser.geminiApiKey || ''
      };

      // 2. Contas & Cartões
      let { data: accounts, error: accLoadErr } = await this.supabase
        .from('accounts')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: true });

      if (!accLoadErr && accounts && accounts.length > 0) {
        const bankAccounts = [];
        const creditCards = [];

        accounts.forEach(a => {
          if (a.type === 'CREDIT_CARD') {
            const existingCard = prevCards.find(
              c => c.id === a.id || (c.name && a.name && c.name.toLowerCase() === a.name.toLowerCase())
            );
            const dbLimit = parseFloat(a.credit_limit);
            const resolvedLimit = (!isNaN(dbLimit) && dbLimit > 0)
              ? dbLimit
              : (parseFloat(existingCard?.creditLimit) || 0);

            creditCards.push({
              id: a.id,
              name: a.name,
              creditLimit: resolvedLimit,
              balance: Math.abs(parseFloat(a.balance || 0)),
              closingDay: a.closing_day || existingCard?.closingDay || 8,
              dueDay: a.due_day || existingCard?.dueDay || 15
            });
          } else {
            const existingAcc = prevAccounts.find(
              acc => acc.id === a.id || acc.type === a.type
            );
            const dbBal = parseFloat(a.balance);
            bankAccounts.push({
              id: a.id,
              name: a.name,
              type: a.type,
              balance: !isNaN(dbBal) ? dbBal : (parseFloat(existingAcc?.balance) || 0),
              dotClass: a.type === 'CHECKING' ? 'nu' : 'inter'
            });
          }
        });

        if (creditCards.length > 0) {
          this.store.state.cards = creditCards;
        }
        if (bankAccounts.length > 0) {
          this.store.state.accounts = bankAccounts;
        }
      } else if (prevCards.length > 0) {
        // Se não tem no banco ainda mas tem localmente, preserva os locais e tenta sincronizar
        for (const c of prevCards) {
          await this.supabase.from('accounts').insert({
            user_id: userId,
            name: c.name,
            type: 'CREDIT_CARD',
            balance: c.balance || 0
          });
        }
      }

      // 3. Transações
      let { data: transactions, error: txLoadErr } = await this.supabase
        .from('transactions')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(30);

      if (!txLoadErr && Array.isArray(transactions)) {
        if (transactions.length > 0 || (this.store.state.transactions || []).length === 0) {
          this.store.state.transactions = transactions.map(t => {
            const isIncome = t.direction === 'INFLOW' || parseFloat(t.amount) > 0;
            return {
              id: t.id,
              description: t.description,
              cleanMerchant: t.description,
              amount: parseFloat(t.amount),
              direction: t.direction,
              category: t.category,
              categoryLabel: isIncome ? 'RECEITA' : (t.category ? t.category.replace('needs_', '').replace('wants_', '').toUpperCase() : 'COMPRA'),
              dateLabel: 'RECENTE',
              account: t.account_name || 'Cartão',
              accountType: t.account_type || (t.payment_method === 'DEBIT_CARD' ? 'CHECKING' : 'CREDIT_CARD'),
              method: t.payment_method || 'CREDIT_CARD',
              installments: t.installments || 1,
              date: t.created_at || new Date().toISOString()
            };
          });
        }
      }

      this.store.recalculateForecast();
      this.store.persist();
      this.renderAll();
    } catch (err) {
      console.error('Erro sincronizando dados do Supabase:', err);
    }
  }

  // ===========================================================================
  // DOM EVENT LISTENERS
  // ===========================================================================
  bindEvents() {
    if (this.btnViewMobile) this.btnViewMobile.addEventListener('click', () => this.switchViewMode('mobile'));
    if (this.btnViewDesktop) this.btnViewDesktop.addEventListener('click', () => this.switchViewMode('desktop'));

    this.navButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        const targetTab = btn.getAttribute('data-tab');
        this.switchTab(targetTab, btn);
      });
    });

    // Ações de Abrir Nova Compra
    if (this.btnHeaderAdd) this.btnHeaderAdd.addEventListener('click', () => this.openTransactionModal());
    if (this.btnNewTransaction) this.btnNewTransaction.addEventListener('click', () => this.openTransactionModal());
    if (this.btnQuickAddPurchase) this.btnQuickAddPurchase.addEventListener('click', () => this.openTransactionModal());

    // Ações de Onboarding / Gerenciar Cartões
    if (this.btnHeaderOnboarding) this.btnHeaderOnboarding.addEventListener('click', () => this.openOnboardingModal());
    if (this.btnOpenOnboarding) this.btnOpenOnboarding.addEventListener('click', () => this.openOnboardingModal());
    if (this.btnManageCards) this.btnManageCards.addEventListener('click', () => this.openOnboardingModal(2));
    if (this.btnManageCardsProfile) this.btnManageCardsProfile.addEventListener('click', () => this.openOnboardingModal(2));
    if (this.btnEditDatesProfile) this.btnEditDatesProfile.addEventListener('click', () => this.openOnboardingModal(1));
    if (this.btnQuickAdjustReal) this.btnQuickAdjustReal.addEventListener('click', () => this.openOnboardingModal(1));
    if (this.btnOpenEditProfile) this.btnOpenEditProfile.addEventListener('click', () => this.openOnboardingModal(1));

    // Ações de Despesas Fixas (Internet, Aluguel, etc.)
    if (this.btnManageFixedExpenses) this.btnManageFixedExpenses.addEventListener('click', () => this.openFixedModal());
    if (this.btnManageFixedProfile) this.btnManageFixedProfile.addEventListener('click', () => this.openFixedModal());
    if (this.btnCloseFixedModal) this.btnCloseFixedModal.addEventListener('click', () => this.closeFixedModal());
    if (this.btnDoneFixedExpenses) this.btnDoneFixedExpenses.addEventListener('click', () => this.closeFixedModal());
    if (this.btnAddFixedExpense) this.btnAddFixedExpense.addEventListener('click', () => this.handleAddFixedExpense());

    // Zerar Dados
    if (this.btnClearTestData) this.btnClearTestData.addEventListener('click', () => this.clearTestDataAndReset());

    // Futurômetro Slider
    if (this.simulatorSlider) {
      this.simulatorSlider.addEventListener('input', (e) => this.onSliderSimulate(e.target.value));
    }

    // FinAI Calculator
    if (this.btnCalculatePurchase) {
      this.btnCalculatePurchase.addEventListener('click', () => this.handleCalculatePurchase());
    }

    // Modals: Compra Manual
    if (this.btnCloseTxModal) this.btnCloseTxModal.addEventListener('click', () => this.closeTransactionModal());
    if (this.btnCancelTx) this.btnCancelTx.addEventListener('click', () => this.closeTransactionModal());
    if (this.btnSaveTx) this.btnSaveTx.addEventListener('click', () => this.handleSaveTransaction());

    // Alternância de Parcelamento no Modal de Compra
    if (this.planSingle && this.planInstallment) {
      this.planSingle.addEventListener('change', () => {
        if (this.groupInstallmentCount) this.groupInstallmentCount.classList.add('hidden');
      });
      this.planInstallment.addEventListener('change', () => {
        if (this.groupInstallmentCount) this.groupInstallmentCount.classList.remove('hidden');
        this.updateInstallmentPreview();
      });
    }

    if (this.txAmount && this.txInstallments) {
      this.txAmount.addEventListener('input', () => this.updateInstallmentPreview());
      this.txInstallments.addEventListener('change', () => this.updateInstallmentPreview());
    }

    // Modals: Onboarding Wizard
    if (this.btnCloseOnboardingModal) this.btnCloseOnboardingModal.addEventListener('click', () => this.closeOnboardingModal());
    if (this.btnNextStep1) this.btnNextStep1.addEventListener('click', () => this.goToOnboardingStep(2));
    if (this.btnPrevStep2) this.btnPrevStep2.addEventListener('click', () => this.goToOnboardingStep(1));
    if (this.btnNextStep2) this.btnNextStep2.addEventListener('click', () => this.goToOnboardingStep(3));
    if (this.btnPrevStep3) this.btnPrevStep3.addEventListener('click', () => this.goToOnboardingStep(2));
    if (this.btnAddCardItem) this.btnAddCardItem.addEventListener('click', () => this.addCardItemRow());
    if (this.btnSaveOnboardingAll) this.btnSaveOnboardingAll.addEventListener('click', () => this.saveOnboardingData());

    // Modals: AI Config
    if (this.btnConfigAI) this.btnConfigAI.addEventListener('click', () => this.openConfigModal());
    if (this.btnCloseConfigModal) this.btnCloseConfigModal.addEventListener('click', () => this.closeConfigModal());
    if (this.btnSaveApiKey) this.btnSaveApiKey.addEventListener('click', () => this.saveApiKey());
    if (this.btnClearApiKey) this.btnClearApiKey.addEventListener('click', () => this.clearApiKey());
  }

  // ===========================================================================
  // RENDERING ENGINE
  // ===========================================================================
  renderAll() {
    this.renderHeaderBalances();
    this.renderCardsOverview();
    this.renderFixedExpensesOverview();
    this.renderTransactions();
    this.renderFuturo();
    this.renderProfile();
    this.populateCardSelects();
  }

  formatCurrency(val) {
    const num = isNaN(val) ? 0 : val;
    return num.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  renderHeaderBalances() {
    const checkingBalance = this.store.state.accounts
      .filter(a => a.type === 'CHECKING' || a.type === 'INVESTMENT')
      .reduce((sum, a) => sum + (parseFloat(a.balance) || 0), 0);

    const totalInvoices = this.store.state.cards.reduce((sum, c) => sum + (parseFloat(c.balance) || 0), 0);
    const netLiquid = checkingBalance - totalInvoices;

    if (this.totalLiquidBalance) {
      this.totalLiquidBalance.textContent = this.formatCurrency(netLiquid);
    }
    if (this.monthInflowTotal) {
      this.monthInflowTotal.textContent = `+ R$ ${this.formatCurrency(this.store.state.forecast.inflowTotal)}`;
    }
    if (this.monthOutflowTotal) {
      this.monthOutflowTotal.textContent = `- R$ ${this.formatCurrency(this.store.state.forecast.outflowTotal)}`;
    }
  }

  renderCardsOverview() {
    const cards = this.store.state.cards || [];
    const totalLimit = cards.reduce((sum, c) => sum + (parseFloat(c.creditLimit) || 0), 0);
    const totalInvoices = cards.reduce((sum, c) => sum + (parseFloat(c.balance) || 0), 0);
    const available = Math.max(0, totalLimit - totalInvoices);

    if (this.totalCreditLimit) this.totalCreditLimit.textContent = `R$ ${this.formatCurrency(totalLimit)}`;
    if (this.totalCurrentInvoice) this.totalCurrentInvoice.textContent = `R$ ${this.formatCurrency(totalInvoices)}`;
    if (this.totalAvailableLimit) this.totalAvailableLimit.textContent = `R$ ${this.formatCurrency(available)}`;

    if (!this.cardsMiniList) return;

    if (cards.length === 0) {
      this.cardsMiniList.innerHTML = `
        <div style="text-align: center; padding: 10px; font-size: 12px; color: #94A3B8;">
          Nenhum cartão cadastrado. Clique em "Configurar" para adicionar seus cartões.
        </div>
      `;
      return;
    }

    const todayDay = new Date().getDate();
    let html = '';
    cards.forEach(c => {
      const dueDay = c.dueDay || 15;
      let dueText = `Vence dia ${dueDay}`;
      if (dueDay >= todayDay) {
        dueText = `Vence em ${dueDay - todayDay} dias (dia ${dueDay})`;
      } else {
        dueText = `Vencimento dia ${dueDay}`;
      }

      html += `
        <div class="card-mini-row">
          <div>
            <div class="card-mini-title">${escapeHTML(c.name)}</div>
            <div class="card-mini-sub">Limite: R$ ${this.formatCurrency(c.creditLimit)} • ${dueText}</div>
          </div>
          <div class="card-mini-invoice">
            Fatura: R$ ${this.formatCurrency(c.balance)}
          </div>
        </div>
      `;
    });

    this.cardsMiniList.innerHTML = html;
  }

  renderFixedExpensesOverview() {
    const fixed = this.store.state.fixedExpenses || [];
    const totalAmount = fixed.reduce((sum, f) => sum + (parseFloat(f.amount) || 0), 0);

    if (this.totalFixedAmount) {
      this.totalFixedAmount.textContent = `R$ ${this.formatCurrency(totalAmount)}`;
    }
    if (this.totalFixedCount) {
      this.totalFixedCount.textContent = `${fixed.length}`;
    }

    if (this.nextFixedDueDate) {
      if (fixed.length === 0) {
        this.nextFixedDueDate.textContent = 'Nenhum';
      } else {
        const today = new Date().getDate();
        const sorted = [...fixed].sort((a, b) => {
          const diffA = (a.dueDay >= today) ? (a.dueDay - today) : (a.dueDay + 31 - today);
          const diffB = (b.dueDay >= today) ? (b.dueDay - today) : (b.dueDay + 31 - today);
          return diffA - diffB;
        });
        const next = sorted[0];
        const nextDiff = (next.dueDay >= today) ? (next.dueDay - today) : (next.dueDay + 31 - today);
        const dayLabel = nextDiff === 0 ? 'Hoje' : `Em ${nextDiff}d (dia ${next.dueDay})`;
        this.nextFixedDueDate.textContent = `${escapeHTML(next.name).substring(0, 8)} • ${dayLabel}`;
      }
    }

    if (this.profileFixedSummary) {
      this.profileFixedSummary.textContent = `${fixed.length} conta(s) cadastrada(s) • Total R$ ${this.formatCurrency(totalAmount)}/mês`;
    }

    if (!this.fixedExpensesMiniList) return;

    if (fixed.length === 0) {
      this.fixedExpensesMiniList.innerHTML = `
        <div style="text-align: center; padding: 12px; font-size: 12px; color: #94A3B8;">
          Nenhuma conta fixa cadastrada. Clique em "+ Gerenciar" para adicionar Internet, Aluguel, etc.
        </div>
      `;
      return;
    }

    const todayDay = new Date().getDate();
    let html = '';
    fixed.forEach(f => {
      const due = f.dueDay || 10;
      let dueText = `Vence dia ${due}`;
      if (due >= todayDay) {
        const diff = due - todayDay;
        dueText = diff === 0 ? 'Vence hoje!' : `Vence em ${diff} dia(s) (dia ${due})`;
      } else {
        dueText = `Vencimento dia ${due}`;
      }

      html += `
        <div class="card-mini-row">
          <div>
            <div class="card-mini-title">${escapeHTML(f.name)}</div>
            <div class="card-mini-sub">${dueText}</div>
          </div>
          <div class="card-mini-invoice text-coral">
            R$ ${this.formatCurrency(f.amount)}
          </div>
        </div>
      `;
    });

    this.fixedExpensesMiniList.innerHTML = html;
  }

  openFixedModal() {
    if (this.modalFixedExpenses) {
      this.modalFixedExpenses.classList.remove('hidden');
      this.renderFixedExpensesModalList();
      if (this.fixedName) this.fixedName.focus();
    }
  }

  closeFixedModal() {
    if (this.modalFixedExpenses) {
      this.modalFixedExpenses.classList.add('hidden');
    }
    this.renderAll();
  }

  handleAddFixedExpense() {
    const name = (this.fixedName?.value || '').trim();
    const amount = parseFloat(this.fixedAmount?.value);
    const dueDay = parseInt(this.fixedDueDay?.value) || 10;
    const category = this.fixedCategory?.value || 'internet';

    if (!name || isNaN(amount) || amount <= 0) {
      this.showToast('Informe o nome da conta e um valor válido.', 'error');
      return;
    }

    const newItem = {
      id: 'fix_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
      name: name,
      amount: amount,
      dueDay: Math.min(31, Math.max(1, dueDay)),
      category: category
    };

    this.store.addFixedExpense(newItem);

    if (this.fixedName) this.fixedName.value = '';
    if (this.fixedAmount) this.fixedAmount.value = '';
    if (this.fixedDueDay) this.fixedDueDay.value = '10';

    this.renderFixedExpensesModalList();
    this.renderAll();
    this.showToast(`Conta "${name}" adicionada com sucesso!`);
  }

  handleRemoveFixedExpense(id) {
    this.store.removeFixedExpense(id);
    this.renderFixedExpensesModalList();
    this.renderAll();
    this.showToast('Conta fixa removida.');
  }

  renderFixedExpensesModalList() {
    if (!this.fixedExpensesListContainer) return;
    const fixed = this.store.state.fixedExpenses || [];

    if (fixed.length === 0) {
      this.fixedExpensesListContainer.innerHTML = `
        <div style="text-align: center; padding: 16px; color: #94A3B8; font-size: 13px;">
          Nenhuma despesa fixa cadastrada ainda.
        </div>
      `;
      return;
    }

    let html = '';
    fixed.forEach(f => {
      html += `
        <div class="fixed-item-card">
          <div class="fixed-item-left">
            <div>
              <div class="fixed-item-title">${escapeHTML(f.name)}</div>
              <div class="fixed-item-sub">Vence todo dia ${f.dueDay}</div>
            </div>
          </div>
          <div class="fixed-item-right">
            <span class="fixed-item-amount text-coral">R$ ${this.formatCurrency(f.amount)}</span>
            <button type="button" class="fixed-btn-delete" data-id="${f.id}" title="Remover conta">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <polyline points="3 6 5 6 21 6"/>
                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
              </svg>
            </button>
          </div>
        </div>
      `;
    });

    this.fixedExpensesListContainer.innerHTML = html;

    this.fixedExpensesListContainer.querySelectorAll('.fixed-btn-delete').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-id');
        this.handleRemoveFixedExpense(id);
      });
    });
  }

  renderTransactions() {
    if (!this.transactionListContainer) return;

    let html = '';
    const txs = this.store.state.transactions.slice(0, 10);

    if (txs.length === 0) {
      this.transactionListContainer.innerHTML = `
        <div class="wealth-empty-state">
          <div class="empty-icon">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><line x1="3" y1="6" x2="21" y2="6"/><path d="M16 10a4 4 0 0 1-8 0"/></svg>
          </div>
          <div class="empty-title">Nenhuma compra registrada ainda</div>
          <p class="empty-desc">Clique no botão "+ Registrar Compra" para lançar compras manuais nos seus cartões ou débito.</p>
        </div>
      `;
      return;
    }

    txs.forEach(tx => {
      const isIncome = tx.direction === 'INFLOW' || tx.amount > 0;
      const amountSign = isIncome ? '+ R$' : '- R$';
      const amountClass = isIncome ? 'style="color: #00F090;"' : '';
      const installmentLabel = (tx.installments && tx.installments > 1) ? ` (${tx.installments}x)` : '';

      html += `
        <div class="wealth-tx-item">
          <div class="wealth-tx-left">
            <div class="wealth-tx-icon-circle">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/></svg>
            </div>
            <div>
              <div class="wealth-tx-name">${escapeHTML(tx.description)}</div>
              <div class="wealth-tx-meta">${escapeHTML(tx.account || 'Cartão')}${installmentLabel} • ${escapeHTML(tx.categoryLabel || 'COMPRA')}</div>
            </div>
          </div>
          <div class="wealth-tx-amount" ${amountClass}>
            ${amountSign} ${this.formatCurrency(Math.abs(tx.amount))}
          </div>
        </div>
      `;
    });

    this.transactionListContainer.innerHTML = html;
  }

  renderFuturo() {
    if (this.futuroClosingAmount) {
      this.futuroClosingAmount.textContent = this.formatCurrency(this.store.state.forecast.projectedClosingBalance);
    }
    if (this.safeDailyValue) {
      this.safeDailyValue.textContent = `R$ ${this.formatCurrency(this.store.state.forecast.safeDailySpend)} /`;
    }
    if (this.simulatorSlider) {
      const safe = Math.round(this.store.state.forecast.safeDailySpend);
      this.simulatorSlider.min = Math.max(10, Math.round(safe * 0.2));
      this.simulatorSlider.max = Math.max(100, Math.round(safe * 2.5));
      this.simulatorSlider.value = safe;
    }
  }

  onSliderSimulate(val) {
    const daily = parseFloat(val) || 0;
    if (this.safeDailyValue) {
      this.safeDailyValue.textContent = `R$ ${this.formatCurrency(daily)} /`;
    }
    const days = this.store.state.forecast.daysRemaining || getDaysRemainingInMonth();
    const checkingBalance = this.store.state.accounts
      .filter(a => a.type === 'CHECKING' || a.type === 'INVESTMENT')
      .reduce((sum, a) => sum + (parseFloat(a.balance) || 0), 0);
    const totalInvoices = this.store.state.cards.reduce((sum, c) => sum + (parseFloat(c.balance) || 0), 0);
    const totalLiquid = checkingBalance - totalInvoices;

    const monthlyNet = parseFloat(this.store.state.user.monthlyNetIncome) || 0;
    const inflow = this.store.state.forecast.inflowTotal || 0;
    const pendingIncome = Math.max(0, monthlyNet - inflow);

    const simulatedClosing = totalLiquid + pendingIncome - (daily * days);
    if (this.futuroClosingAmount) {
      this.futuroClosingAmount.textContent = this.formatCurrency(simulatedClosing);
    }
  }

  renderProfile() {
    const user = this.store.state.user;
    if (this.profileDisplayName) this.profileDisplayName.textContent = user.name || 'Membro Aura';
    if (this.profileRoleText) this.profileRoleText.textContent = user.role || 'MEMBRO AURA';
    if (this.profileAvatarText) this.profileAvatarText.textContent = user.avatar || 'MA';
    if (this.profileCardsSummary) {
      const count = (this.store.state.cards || []).length;
      this.profileCardsSummary.textContent = `${count} cartão(ões) de crédito cadastrado(s)`;
    }
  }

  populateCardSelects() {
    const cards = this.store.state.cards || [];
    const accounts = this.store.state.accounts || [];

    // Preenche select do modal de compra
    if (this.txAccount) {
      let options = '';
      cards.forEach(c => {
        const limit = parseFloat(c.creditLimit) || 0;
        const avail = Math.max(0, limit - (c.balance || 0));
        options += `<option value="${escapeHTML(c.name)}" data-type="CREDIT_CARD" data-id="${c.id}">${escapeHTML(c.name)} (Disp: R$ ${this.formatCurrency(avail)})</option>`;
      });

      accounts.forEach(a => {
        options += `<option value="${escapeHTML(a.name)}" data-type="${a.type}" data-id="${a.id}">${escapeHTML(a.name)} (Saldo: R$ ${this.formatCurrency(a.balance)})</option>`;
      });

      this.txAccount.innerHTML = options;
    }

    // Preenche select do simulador FinAI
    if (this.selectPurchaseCard) {
      let options = '';
      cards.forEach(c => {
        const limit = parseFloat(c.creditLimit) || 0;
        const avail = Math.max(0, limit - (c.balance || 0));
        options += `<option value="${escapeHTML(c.name)}">${escapeHTML(c.name)} (Limite: R$ ${this.formatCurrency(limit)} | Disp: R$ ${this.formatCurrency(avail)})</option>`;
      });
      if (cards.length === 0) {
        options = '<option value="">Nenhum cartão cadastrado</option>';
      }
      this.selectPurchaseCard.innerHTML = options;
    }
  }

  // ===========================================================================
  // MODAL NOVA COMPRA (LANÇAMENTO MANUAL DIRETO)
  // ===========================================================================
  openTransactionModal() {
    if (this.modalTransaction) {
      this.populateCardSelects();
      if (this.txDate) this.txDate.valueAsDate = new Date();
      this.modalTransaction.classList.remove('hidden');
      this.txDescription?.focus();
    }
  }

  closeTransactionModal() {
    if (this.modalTransaction) {
      this.modalTransaction.classList.add('hidden');
      this.txDescription.value = '';
      this.txAmount.value = '';
      if (this.planSingle) this.planSingle.checked = true;
      if (this.groupInstallmentCount) this.groupInstallmentCount.classList.add('hidden');
    }
  }

  updateInstallmentPreview() {
    const val = parseFloat(this.txAmount?.value) || 0;
    const installments = parseInt(this.txInstallments?.value) || 1;
    if (val > 0 && installments > 1) {
      const part = val / installments;
      if (this.installmentCalcPreview) {
        this.installmentCalcPreview.textContent = `${installments}x de R$ ${this.formatCurrency(part)}`;
      }
    }
  }

  async handleSaveTransaction() {
    const desc = (this.txDescription?.value || '').trim();
    const amountVal = parseFloat(this.txAmount?.value);
    const category = this.txCategory?.value || 'other';
    const accountName = this.txAccount?.value || 'Cartão';
    const selectedOption = this.txAccount?.selectedOptions[0];
    const accountType = selectedOption?.getAttribute('data-type') || 'CREDIT_CARD';
    const accountId = selectedOption?.getAttribute('data-id') || null;

    const isInstallment = this.planInstallment?.checked;
    const installments = isInstallment ? (parseInt(this.txInstallments?.value) || 1) : 1;

    if (!desc || isNaN(amountVal) || amountVal <= 0) {
      this.showToast('Informe o que comprou e um valor válido.', 'error');
      return;
    }

    const newTx = {
      id: 'tx_' + Date.now(),
      description: desc,
      cleanMerchant: desc,
      amount: -amountVal,
      direction: 'OUTFLOW',
      category: category,
      categoryLabel: category.replace('needs_', '').replace('wants_', '').toUpperCase(),
      account: accountName,
      accountType: accountType,
      cardId: accountId,
      installments: installments,
      date: this.txDate?.value || new Date().toISOString()
    };

    this.store.addTransaction(newTx);
    this.closeTransactionModal();
    this.renderAll();

    // Notificação visual na ilha dinâmica
    if (this.phoneDynamicIsland) this.phoneDynamicIsland.classList.add('expanded');
    if (this.islandNotification) this.islandNotification.style.display = 'flex';
    if (this.islandText) this.islandText.textContent = `Compra: R$ ${this.formatCurrency(amountVal)} no ${accountName}`;

    setTimeout(() => {
      if (this.phoneDynamicIsland) this.phoneDynamicIsland.classList.remove('expanded');
      if (this.islandNotification) this.islandNotification.style.display = 'none';
    }, 2800);

    this.showToast(`Compra de R$ ${this.formatCurrency(amountVal)} registrada com sucesso!`);

    // Persistência no Supabase
    if (this.supabase && this.currentUser) {
      try {
        await this.supabase.from('transactions').insert({
          user_id: this.currentUser.id,
          account_name: accountName,
          description: desc,
          amount: -amountVal,
          direction: 'OUTFLOW',
          category: category,
          payment_method: accountType === 'CREDIT_CARD' ? 'CREDIT_CARD' : 'DEBIT_CARD'
        });

        const isUuid = (val) => typeof val === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(val);

        if (accountType === 'CREDIT_CARD') {
          const targetCard = this.store.state.cards.find(c => c.id === accountId || c.name === accountName);
          if (targetCard) {
            if (isUuid(targetCard.id)) {
              await this.supabase.from('accounts').update({ balance: targetCard.balance }).eq('id', targetCard.id);
            } else {
              await this.supabase.from('accounts').update({ balance: targetCard.balance }).eq('user_id', this.currentUser.id).eq('name', targetCard.name);
            }
          }
        } else {
          const targetAcc = this.store.state.accounts.find(a => a.id === accountId || a.name === accountName);
          if (targetAcc) {
            if (isUuid(targetAcc.id)) {
              await this.supabase.from('accounts').update({ balance: targetAcc.balance }).eq('id', targetAcc.id);
            } else {
              await this.supabase.from('accounts').update({ balance: targetAcc.balance }).eq('user_id', this.currentUser.id).eq('name', targetAcc.name);
            }
          }
        }
      } catch (err) {
        console.error('Erro salvando no Supabase:', err);
      }
    }
  }

  // ===========================================================================
  // FINAI: SIMULADOR DE PARCELAMENTO SAUDÁVEL
  // "Quero comprar algo, mas parcelo em quantas vezes?? Esse valor é saudável pra mim??"
  // ===========================================================================
  handleCalculatePurchase() {
    const itemName = (this.inputItemName?.value || '').trim();
    const itemAmount = parseFloat(this.inputItemAmount?.value);

    if (!itemName || isNaN(itemAmount) || itemAmount <= 0) {
      this.showToast('Informe o item e o valor total da compra.', 'error');
      return;
    }

    const netIncome = this.store.state.user.monthlyNetIncome || 0;
    const workHoursPerMonth = this.store.state.user.workHoursPerMonth || 160;
    const hourlyWage = (netIncome > 0 && workHoursPerMonth > 0) ? (netIncome / workHoursPerMonth) : 0;

    let workHoursText = 'Defina sua renda';
    let hoursPart = 0;
    let minutesPart = 0;
    if (hourlyWage > 0) {
      const workHours = itemAmount / hourlyWage;
      hoursPart = Math.floor(workHours);
      minutesPart = Math.round((workHours - hoursPart) * 60);
      workHoursText = `${hoursPart}h ${minutesPart}min`;
    }

    const safeDaily = this.store.state.forecast.safeDailySpend || 0;
    const days = this.store.state.forecast.daysRemaining || getDaysRemainingInMonth();
    const remainingMargin = safeDaily * days;

    // Cartão selecionado
    const cardName = this.selectPurchaseCard?.value || 'Cartão';
    const targetCard = (this.store.state.cards || []).find(c => c.name === cardName);
    const cardLimit = targetCard ? (parseFloat(targetCard.creditLimit) || 0) : 0;
    const cardInvoice = targetCard ? (targetCard.balance || 0) : 0;
    const limitAvailable = Math.max(0, cardLimit - cardInvoice);

    const limitImpactPct = cardLimit > 0 ? ((itemAmount / cardLimit) * 100).toFixed(1) : 0;

    if (this.metricWorkHours) this.metricWorkHours.textContent = workHoursText;
    if (this.metricLimitImpact) this.metricLimitImpact.textContent = `${limitImpactPct}%`;

    const impactOnDaily = (itemAmount / days).toFixed(2);
    const newDaily = Math.max(0, safeDaily - (itemAmount / days)).toFixed(2);
    if (this.metricDailyImpact) this.metricDailyImpact.textContent = `R$ ${this.formatCurrency(parseFloat(newDaily))}`;

    // Gera tabela comparativa de 1x até 12x
    const optionsToSimulate = [1, 2, 3, 4, 6, 8, 10, 12];
    let recommendedCount = 1;
    let recHighlight = '';
    let recReason = '';
    let verdictClass = 'verdict-green';
    let verdictText = 'Compra 100% Saudável';

    // Heurística de recomendação inteligente:
    // Se a compra for pequena (menor que 2 dias de gasto seguro ou < R$ 150): prefira 1x ou até 2x
    if (itemAmount <= 150 || (safeDaily > 0 && itemAmount <= safeDaily * 2)) {
      recommendedCount = 1;
      verdictClass = 'verdict-green';
      verdictText = 'Compra Saudável';
      recHighlight = `Pague em 1x à vista (R$ ${this.formatCurrency(itemAmount)})`;
      recReason = `O valor de R$ ${this.formatCurrency(itemAmount)} é baixo em relação à sua renda e cabe tranquilamente no saldo à vista. Se a loja oferecer desconto no PIX, aproveite!`;
    } else {
      // Procura o menor número de parcelas onde a parcela consuma menos de 10% da renda líquida
      let found = false;
      for (const n of optionsToSimulate) {
        const part = itemAmount / n;
        const shareOfIncome = netIncome > 0 ? (part / netIncome) : 0;
        if (shareOfIncome <= 0.08 || part <= (safeDaily * 3)) {
          recommendedCount = n;
          found = true;
          break;
        }
      }
      if (!found) recommendedCount = 10;

      const recPart = itemAmount / recommendedCount;
      if (itemAmount > limitAvailable) {
        verdictClass = 'verdict-red';
        verdictText = 'Risco: Limite Excedido';
        recHighlight = `Atenção: Limite insuficiente no ${cardName}`;
        recReason = `Esta compra de R$ ${this.formatCurrency(itemAmount)} ultrapassa o limite disponível atual de R$ ${this.formatCurrency(limitAvailable)}. Reduza o valor ou utilize outro cartão.`;
      } else if (netIncome > 0 && itemAmount > (netIncome * 0.5)) {
        verdictClass = 'verdict-yellow';
        verdictText = 'Requer Atenção';
        recHighlight = `Parcele em até ${recommendedCount}x de R$ ${this.formatCurrency(recPart)}`;
        recReason = `Essa compra compromete parte expressiva da sua renda. Em ${recommendedCount}x sem juros, o impacto mensal será de apenas R$ ${this.formatCurrency(recPart)}/mês, preservando suas próximas faturas.`;
      } else {
        verdictClass = 'verdict-green';
        verdictText = 'Parcelamento Saudável';
        recHighlight = `Parcele em até ${recommendedCount}x de R$ ${this.formatCurrency(recPart)}`;
        recReason = `Diluir em ${recommendedCount}x sem juros mantém seu gasto diário seguro no verde sem sufocar o vencimento do cartão dia ${targetCard?.dueDay || 15}.`;
      }
    }

    if (this.aiRecHighlightText) this.aiRecHighlightText.textContent = recHighlight;
    if (this.aiRecReasonText) this.aiRecReasonText.textContent = recReason;

    // Renderiza a tabela de simulação
    let tableHtml = '';
    optionsToSimulate.forEach(n => {
      const partVal = itemAmount / n;
      const shareOfMargin = remainingMargin > 0 ? ((partVal / remainingMargin) * 100).toFixed(0) : 0;
      const isRec = n === recommendedCount;

      let badgeClass = 'healthy';
      let badgeLabel = 'Saudável';
      if (shareOfMargin > 30) {
        badgeClass = 'danger';
        badgeLabel = 'Pesado';
      } else if (shareOfMargin > 15) {
        badgeClass = 'caution';
        badgeLabel = 'Moderado';
      }

      tableHtml += `
        <div class="sim-row ${isRec ? 'recommended' : ''}">
          <div class="sim-left">
            ${n}x de R$ ${this.formatCurrency(partVal)} ${isRec ? '<strong>(Ideal)</strong>' : ''}
          </div>
          <div class="sim-right">
            <span class="sim-share">${shareOfMargin}% da margem</span>
            <span class="sim-badge ${badgeClass}">${badgeLabel}</span>
          </div>
        </div>
      `;
    });

    if (this.installmentsSimTable) {
      this.installmentsSimTable.innerHTML = tableHtml;
    }

    // Rationale comportamental
    const cleanItemName = escapeHTML(itemName);
    let rationale = `A compra de "<strong>${cleanItemName}</strong>" (R$ ${this.formatCurrency(itemAmount)}) equivale a <strong>${hoursPart}h e ${minutesPart}min de esforço</strong> do seu trabalho. `;
    if (recommendedCount > 1) {
      rationale += `Optando por <strong>${recommendedCount} parcelas de R$ ${this.formatCurrency(itemAmount / recommendedCount)}</strong>, sua fatura com vencimento em ${targetCard?.dueDay || 15} permanecerá dentro do limite e seu caixa diário não sofrerá aperto repentino.`;
    } else {
      rationale += `Como o valor é saudável para o seu padrão mensal, quitar à vista elimina dívidas futuras e mantém sua mente livre.`;
    }

    if (this.rationaleText) this.rationaleText.innerHTML = rationale;
    if (this.verdictPill) {
      this.verdictPill.className = 'verdict-pill ' + verdictClass;
      this.verdictPill.textContent = verdictText;
    }

    if (this.purchaseResultCard) {
      this.purchaseResultCard.classList.remove('hidden');
    }
  }

  // ===========================================================================
  // ONBOARDING WIZARD (3 ETAPAS: RENDA, CARTÕES & LIMITES, SALDOS)
  // ===========================================================================
  openOnboardingModal(initialStep = 1) {
    if (!this.modalOnboarding) return;
    this.goToOnboardingStep(initialStep);

    // Preenche etapa 1
    const user = this.store.state.user;
    if (this.obUserName) this.obUserName.value = user.name || '';
    if (this.obNetIncome) this.obNetIncome.value = user.monthlyNetIncome || '';
    if (this.obSalaryDay) this.obSalaryDay.value = user.salaryDay || 5;
    if (this.obWorkHours) this.obWorkHours.value = user.workHoursPerMonth || 160;
    if (this.obFixedExpensesDay) this.obFixedExpensesDay.value = user.fixedExpensesDay || 10;

    // Preenche etapa 2: Cartões
    this.renderOnboardingCardItems();

    // Preenche etapa 3: Saldos
    const checking = this.store.state.accounts.find(a => a.type === 'CHECKING');
    const invest = this.store.state.accounts.find(a => a.type === 'INVESTMENT');
    if (this.obCheckingBalance) this.obCheckingBalance.value = checking ? checking.balance : '';
    if (this.obInvestmentsBalance) this.obInvestmentsBalance.value = invest ? invest.balance : '';

    this.modalOnboarding.classList.remove('hidden');
  }

  closeOnboardingModal() {
    if (this.modalOnboarding) {
      this.modalOnboarding.classList.add('hidden');
    }
  }

  goToOnboardingStep(step) {
    this.currentOnboardingStep = step;
    if (this.onboardingStep1) this.onboardingStep1.classList.toggle('hidden', step !== 1);
    if (this.onboardingStep2) this.onboardingStep2.classList.toggle('hidden', step !== 2);
    if (this.onboardingStep3) this.onboardingStep3.classList.toggle('hidden', step !== 3);

    if (this.stepPill1) {
      this.stepPill1.className = step === 1 ? 'step-indicator active' : (step > 1 ? 'step-indicator done' : 'step-indicator');
    }
    if (this.stepPill2) {
      this.stepPill2.className = step === 2 ? 'step-indicator active' : (step > 2 ? 'step-indicator done' : 'step-indicator');
    }
    if (this.stepPill3) {
      this.stepPill3.className = step === 3 ? 'step-indicator active' : 'step-indicator';
    }

    if (this.onboardingModalSub) {
      const titles = ['', 'Etapa 1 de 3: Renda & Datas', 'Etapa 2 de 3: Cartões, Limites & Vencimentos', 'Etapa 3 de 3: Saldos Bancários'];
      this.onboardingModalSub.textContent = titles[step] || '';
    }
  }

  renderOnboardingCardItems() {
    if (!this.obCardsContainer) return;
    if (!this.store.state.cards || this.store.state.cards.length === 0) {
      this.store.state.cards = [{
        id: 'card_' + Date.now(),
        name: 'Cartão Principal',
        creditLimit: 0,
        balance: 0,
        closingDay: 8,
        dueDay: 15
      }];
    }
    const cards = this.store.state.cards;
    let html = '';

    cards.forEach((c, idx) => {
      html += `
        <div class="ob-card-item" data-index="${idx}">
          <div class="ob-card-item-header">
            <span>Cartão #${idx + 1}</span>
            ${cards.length > 1 ? `<button type="button" class="btn-remove-card-item" onclick="app.removeCardItemRow(${idx})" title="Remover Cartão">&times;</button>` : ''}
          </div>
          <div class="input-group">
            <label>Nome do Cartão (ex: Nubank, Itaú, Inter)</label>
            <input type="text" class="card-input-name wealth-input" value="${escapeHTML(c.name)}" placeholder="Ex: Nubank Roxinho" required>
          </div>
          <div class="input-row-grid">
            <div class="input-group">
              <label>Limite Total (R$)</label>
              <input type="number" class="card-input-limit wealth-input" value="${c.creditLimit || ''}" placeholder="Ex: 5000" step="50" required>
            </div>
            <div class="input-group">
              <label>Fatura Atual (R$)</label>
              <input type="number" class="card-input-balance wealth-input" value="${c.balance || ''}" placeholder="0,00" step="10">
            </div>
          </div>
          <div class="input-row-grid">
            <div class="input-group">
              <label>Dia do Fechamento</label>
              <input type="number" class="card-input-closing wealth-input" value="${c.closingDay || 8}" min="1" max="31">
            </div>
            <div class="input-group">
              <label>Dia do Vencimento</label>
              <input type="number" class="card-input-due wealth-input" value="${c.dueDay || 15}" min="1" max="31">
            </div>
          </div>
        </div>
      `;
    });

    this.obCardsContainer.innerHTML = html;
  }

  addCardItemRow() {
    const cards = this.store.state.cards || [];
    cards.push({
      id: 'card_' + Date.now(),
      name: `Novo Cartão ${cards.length + 1}`,
      creditLimit: 3000.00,
      balance: 0.00,
      closingDay: 8,
      dueDay: 15
    });
    this.renderOnboardingCardItems();
  }

  removeCardItemRow(idx) {
    const cards = this.store.state.cards || [];
    if (cards.length > 1) {
      cards.splice(idx, 1);
      this.renderOnboardingCardItems();
    }
  }

  async saveOnboardingData() {
    // 1. Coleta dados da etapa 1
    const name = (this.obUserName?.value || '').trim() || 'Meu Perfil';
    const netIncome = parseFloat(this.obNetIncome?.value) || 0;
    const salaryDay = parseInt(this.obSalaryDay?.value) || 5;
    const workHours = parseFloat(this.obWorkHours?.value) || 160;
    const fixedDay = parseInt(this.obFixedExpensesDay?.value) || 10;
    const wage = workHours > 0 ? parseFloat((netIncome / workHours).toFixed(2)) : 0;

    const parts = name.split(' ').filter(p => p.length > 0);
    const initials = parts.length > 1
      ? (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
      : name.substring(0, 2).toUpperCase();

    this.store.state.user.name = name;
    this.store.state.user.avatar = initials;
    this.store.state.user.monthlyNetIncome = netIncome;
    this.store.state.user.salaryDay = salaryDay;
    this.store.state.user.fixedExpensesDay = fixedDay;
    this.store.state.user.workHoursPerMonth = workHours;
    this.store.state.user.hourlyWage = wage;

    // 2. Coleta dados da etapa 2 (Cartões)
    const cardElements = document.querySelectorAll('.ob-card-item');
    const updatedCards = [];

    cardElements.forEach((el, index) => {
      const cardName = el.querySelector('.card-input-name')?.value.trim() || `Cartão ${index + 1}`;
      const limit = parseFloat(el.querySelector('.card-input-limit')?.value) || 1000;
      const invoice = parseFloat(el.querySelector('.card-input-balance')?.value) || 0;
      const closing = parseInt(el.querySelector('.card-input-closing')?.value) || 8;
      const due = parseInt(el.querySelector('.card-input-due')?.value) || 15;

      updatedCards.push({
        id: this.store.state.cards[index]?.id || ('card_' + Date.now() + '_' + index),
        name: cardName,
        creditLimit: limit,
        balance: invoice,
        closingDay: closing,
        dueDay: due
      });
    });

    this.store.state.cards = updatedCards;

    // 3. Coleta dados da etapa 3 (Saldos)
    const checkingVal = parseFloat(this.obCheckingBalance?.value) || 0;
    const investVal = parseFloat(this.obInvestmentsBalance?.value) || 0;

    let checkingAcc = this.store.state.accounts.find(a => a.type === 'CHECKING');
    if (!checkingAcc) {
      checkingAcc = { id: 'acc_checking', name: 'Conta Corrente', type: 'CHECKING', balance: checkingVal, dotClass: 'nu' };
      this.store.state.accounts.push(checkingAcc);
    } else {
      checkingAcc.balance = checkingVal;
    }

    let investAcc = this.store.state.accounts.find(a => a.type === 'INVESTMENT');
    if (!investAcc) {
      investAcc = { id: 'acc_invest', name: 'Investimentos & Poupança', type: 'INVESTMENT', balance: investVal, dotClass: 'inter' };
      this.store.state.accounts.push(investAcc);
    } else {
      investAcc.balance = investVal;
    }

    this.store.recalculateForecast();
    this.store.persist();
    this.closeOnboardingModal();
    this.renderAll();
    this.showToast('Configuração salva com sucesso!');

    // Sincronização com Supabase (com fallback automático para colunas opcionais)
    if (this.supabase && this.currentUser) {
      try {
        const { error: profErr } = await this.supabase.from('profiles').upsert({
          id: this.currentUser.id,
          name: name,
          monthly_net_income: netIncome,
          salary_day: salaryDay,
          fixed_expenses_day: fixedDay,
          work_hours_per_month: workHours,
          hourly_wage: wage
        });

        if (profErr) {
          await this.supabase.from('profiles').upsert({
            id: this.currentUser.id,
            name: name,
            monthly_net_income: netIncome,
            hourly_wage: wage
          });
        }

        // Limpa e reinsere contas do usuário para evitar duplicidade
        await this.supabase.from('accounts').delete().eq('user_id', this.currentUser.id);

        const accountsWithMeta = [
          {
            user_id: this.currentUser.id,
            name: 'Conta Corrente',
            type: 'CHECKING',
            balance: checkingVal
          },
          {
            user_id: this.currentUser.id,
            name: 'Investimentos & Poupança',
            type: 'INVESTMENT',
            balance: investVal
          }
        ];

        for (const c of updatedCards) {
          accountsWithMeta.push({
            user_id: this.currentUser.id,
            name: c.name,
            type: 'CREDIT_CARD',
            balance: c.balance,
            credit_limit: c.creditLimit,
            closing_day: c.closingDay,
            due_day: c.dueDay
          });
        }

        let { data: insertedAccs, error: accErr } = await this.supabase
          .from('accounts')
          .insert(accountsWithMeta)
          .select();

        if (accErr) {
          const basicAccounts = accountsWithMeta.map(({ user_id, name: accName, type, balance }) => ({
            user_id,
            name: accName,
            type,
            balance
          }));
          const fallbackRes = await this.supabase.from('accounts').insert(basicAccounts).select();
          insertedAccs = fallbackRes.data;
        }

        // Atualiza os IDs locais com os UUIDs reais retornados pelo Supabase
        if (Array.isArray(insertedAccs)) {
          insertedAccs.forEach(row => {
            if (row.type === 'CREDIT_CARD') {
              const match = this.store.state.cards.find(c => c.name === row.name);
              if (match) match.id = row.id;
            } else {
              const matchAcc = this.store.state.accounts.find(a => a.type === row.type);
              if (matchAcc) matchAcc.id = row.id;
            }
          });
          this.store.persist();
        }
      } catch (e) {
        console.error('Erro salvando onboarding no Supabase:', e);
      }
    }
  }

  // ===========================================================================
  // RESET / LIMPEZA DE DADOS
  // ===========================================================================
  async clearTestDataAndReset() {
    const confirmed = await this.showConfirmModal({
      title: 'Zerar Dados Financeiros',
      message: 'Todos os lançamentos, cartões, contas fixas e saldos atuais serão redefinidos para você iniciar uma nova configuração do zero.',
      confirmText: 'Sim, Zerar Dados',
      icon: 'reset'
    });
    if (!confirmed) return;

    if (this.supabase && this.currentUser) {
      try {
        await this.supabase.from('transactions').delete().eq('user_id', this.currentUser.id);
        await this.supabase.from('accounts').delete().eq('user_id', this.currentUser.id);
        await this.supabase.from('profiles').update({ monthly_net_income: 0, hourly_wage: 0 }).eq('id', this.currentUser.id);
      } catch (e) {
        console.error('Erro limpando dados no Supabase:', e);
      }
    }

    this.store.reset();
    if (this.currentUser) {
      this.store.state.user.id = this.currentUser.id;
      this.store.state.user.email = this.currentUser.email || '';
    }
    localStorage.removeItem('aura_wealth_state');

    this.renderAll();
    this.showToast('Dados limpos! Vamos configurar suas informações reais.');
    this.openOnboardingModal(1);
  }

  // ===========================================================================
  // AI CONFIG MODAL
  // ===========================================================================
  openConfigModal() {
    if (this.inputApiKey) this.inputApiKey.value = this.store.state.user.geminiApiKey || '';
    if (this.modalConfigAI) this.modalConfigAI.classList.remove('hidden');
  }

  closeConfigModal() {
    if (this.modalConfigAI) this.modalConfigAI.classList.add('hidden');
  }

  saveApiKey() {
    const key = (this.inputApiKey?.value || '').trim();
    this.store.state.user.geminiApiKey = key;
    this.store.persist();
    this.closeConfigModal();
    this.showToast(key ? 'Chave Gemini API salva com sucesso!' : 'Modo local ativado.');
  }

  clearApiKey() {
    this.store.state.user.geminiApiKey = '';
    if (this.inputApiKey) this.inputApiKey.value = '';
    this.store.persist();
    this.closeConfigModal();
    this.showToast('Chave removida.');
  }

  // ===========================================================================
  // NAVIGATION & VIEW SWITCHERS
  // ===========================================================================
  switchViewMode(mode) {
    if (mode === 'desktop') {
      if (this.viewportWrapper) this.viewportWrapper.className = 'app-viewport-wrapper mode-desktop';
      if (this.btnViewDesktop) this.btnViewDesktop.classList.add('active');
      if (this.btnViewMobile) this.btnViewMobile.classList.remove('active');
    } else {
      if (this.viewportWrapper) this.viewportWrapper.className = 'app-viewport-wrapper mode-mobile';
      if (this.btnViewMobile) this.btnViewMobile.classList.add('active');
      if (this.btnViewDesktop) this.btnViewDesktop.classList.remove('active');
    }
  }

  switchTab(targetPanelId, activeBtn) {
    this.tabPanels.forEach(panel => {
      panel.classList.remove('active');
    });

    const target = document.getElementById(targetPanelId);
    if (target) {
      target.classList.add('active');
      const scroller = document.getElementById('tabContentScroll');
      if (scroller) scroller.scrollTop = 0;
    }

    this.navButtons.forEach(btn => btn.classList.remove('active'));
    if (activeBtn) activeBtn.classList.add('active');
  }

  showConfirmModal({ title = 'Confirmar ação', message = '', confirmText = 'Confirmar', cancelText = 'Cancelar', icon = 'alert' }) {
    return new Promise((resolve) => {
      if (!this.modalConfirm) {
        resolve(false);
        return;
      }

      if (this.confirmModalTitle) this.confirmModalTitle.textContent = title;
      if (this.confirmModalMessage) this.confirmModalMessage.textContent = message;
      if (this.btnConfirmOk) this.btnConfirmOk.textContent = confirmText;
      if (this.btnConfirmCancel) this.btnConfirmCancel.textContent = cancelText;

      if (this.confirmModalIcon) {
        if (icon === 'reset') {
          this.confirmModalIcon.innerHTML = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>`;
        } else if (icon === 'logout') {
          this.confirmModalIcon.innerHTML = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>`;
        } else {
          this.confirmModalIcon.innerHTML = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`;
        }
      }

      const cleanup = (result) => {
        this.modalConfirm.classList.add('hidden');
        if (this.btnConfirmOk) this.btnConfirmOk.removeEventListener('click', onOk);
        if (this.btnConfirmCancel) this.btnConfirmCancel.removeEventListener('click', onCancel);
        this.modalConfirm.removeEventListener('click', onBackdrop);
        resolve(result);
      };

      const onOk = () => cleanup(true);
      const onCancel = () => cleanup(false);
      const onBackdrop = (e) => {
        if (e.target === this.modalConfirm) cleanup(false);
      };

      if (this.btnConfirmOk) this.btnConfirmOk.addEventListener('click', onOk);
      if (this.btnConfirmCancel) this.btnConfirmCancel.addEventListener('click', onCancel);
      this.modalConfirm.addEventListener('click', onBackdrop);
      this.modalConfirm.classList.remove('hidden');
    });
  }

  showToast(message, type = 'success') {
    if (!this.toastContainer) return;
    const toast = document.createElement('div');
    toast.className = 'toast';
    const iconSvg = type === 'error'
      ? `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`
      : `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>`;
    toast.innerHTML = `${iconSvg}<span>${escapeHTML(message)}</span>`;
    this.toastContainer.appendChild(toast);

    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transition = 'opacity 0.4s ease';
      setTimeout(() => toast.remove(), 400);
    }, 3200);
  }

  startClock() {
    const updateTime = () => {
      const now = new Date();
      const hours = String(now.getHours()).padStart(2, '0');
      const minutes = String(now.getMinutes()).padStart(2, '0');
      const clockEl = document.getElementById('statusClock');
      if (clockEl) clockEl.textContent = `${hours}:${minutes}`;
    };
    updateTime();
    setInterval(updateTime, 30000);
  }
}

// Inicialização Global
let app;
document.addEventListener('DOMContentLoaded', () => {
  app = new AuraApp();
});
