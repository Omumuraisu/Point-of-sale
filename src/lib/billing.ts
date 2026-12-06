import { isSupabaseConfigured, supabase } from './supabase';
import { debugError } from './debugLogging';

export type BillingStatus = 'pending' | 'partially_paid' | 'overdue' | 'overdue_partially_paid' | 'fully_paid';

export interface BillingScope {
    businessId: number | null | undefined;
}

export interface BillingFocus {
    billingCycleId?: number | null;
    billingMonth?: string | null;
}

export type BillingUtilityType = 'rent' | 'electricity' | 'water' | 'other';
export type ChargeableUtilityType = Exclude<BillingUtilityType, 'other'>;

export interface BillingCharge {
    id: number;
    code: string;
    label: string;
    amount: number;
    description: string | null;
    utilityType: Exclude<BillingUtilityType, 'other'> | null;
}

export interface BillPaymentAllocation {
    transactionId: number;
    allocationId: number;
    amount: number;
    paymentDate: string | null;
    referenceNumber: string | null;
    notes: string | null;
    recordedByStaffId: number | null;
    recordedBy: string | null;
    recordedAt: string | null;
    utilityType: BillingUtilityType | null;
}

export interface MonthlyBillBalance {
    monthlyBillId: number;
    billingCycleId: number | null;
    businessOwnerId: number;
    businessId: number;
    stallNumber: string;
    billingMonth: string;
    dueDate: string;
    ownerName: string;
    businessName: string;
    issuedAt: string;
    totalAmount: number;
    rentAmount: number;
    electricityAmount: number;
    waterAmount: number;
    otherAmount: number;
    appliedAmount: number;
    balance: number;
    status: BillingStatus;
    isArrears: boolean;
    chargeBreakdown: BillingCharge[];
    paymentHistory: BillPaymentAllocation[];
}

export interface UtilityPenaltyBreakdown {
    originalUtilityAmount: number;
    unpaidPrincipal: number;
    surcharge: number;
    interest: number;
    additional36MonthCharge: number;
    totalUtilityBalance: number;
    interestMonths: number;
    totalPenalty: number;
}

export interface BillingSummary {
    currentBill: MonthlyBillBalance;
    arrearsBills: MonthlyBillBalance[];
    arrearsAmount: number;
    totalOutstanding: number;
    focusedBillId: number | null;
}

export interface PaymentHistoryEntry {
    paymentId: number;
    amount: number;
    paidAt: string | null;
    referenceNumber: string | null;
    notes: string | null;
    recordedBy: string | null;
    recordedAt: string | null;
    allocations: PaymentHistoryAllocation[];
}

export interface PaymentHistoryAllocation {
    allocationId: number;
    monthlyBillId: number;
    billingMonth: string;
    utilityType: BillingUtilityType | null;
    amount: number;
}

interface MonthlyBillBalanceRow {
    monthly_bill_id: number | string | null;
    billing_cycle_id: number | string | null;
    business_owner_id: number | string | null;
    business_id: number | string | null;
    stall_number: string | null;
    billing_month: string | null;
    due_date: string | null;
    owner_name: string | null;
    business_name: string | null;
    issued_at: string | null;
    total_amount: number | string | null;
    rent_amount: number | string | null;
    electricity_amount: number | string | null;
    water_amount: number | string | null;
    other_amount: number | string | null;
    applied_amount: number | string | null;
    balance: number | string | null;
    status: string | null;
    is_arrears: boolean | null;
    charge_breakdown: unknown;
    payment_history: unknown;
}

const BILLING_STATUSES = new Set<BillingStatus>([
    'pending', 'partially_paid', 'overdue', 'overdue_partially_paid', 'fully_paid',
]);

const toAmount = (value: unknown): number => {
    const amount = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(amount) ? amount : 0;
};

const toInteger = (value: unknown): number => {
    const integer = typeof value === 'number' ? value : Number(value);
    return Number.isSafeInteger(integer) ? integer : 0;
};

const toNullableInteger = (value: unknown): number | null => {
    if (value === null || value === undefined || value === '') return null;
    const integer = toInteger(value);
    return integer > 0 ? integer : null;
};

const toBillingUtilityType = (value: unknown, allowOther: boolean): BillingUtilityType | null => {
    if (value === 'rent' || value === 'electricity' || value === 'water') return value;
    if (allowOther && value === 'other') return value;
    return null;
};

const asRecordArray = (value: unknown): Record<string, unknown>[] => {
    let parsed = value;
    if (typeof value === 'string') {
        try { parsed = JSON.parse(value); } catch { return []; }
    }
    return Array.isArray(parsed)
        ? parsed.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
        : [];
};

const mapCharges = (value: unknown): BillingCharge[] => asRecordArray(value).map((charge) => ({
    id: toInteger(charge.id),
    code: typeof charge.code === 'string' ? charge.code : 'other',
    label: typeof charge.label === 'string' && charge.label.trim() ? charge.label : 'Other charge',
    amount: toAmount(charge.amount),
    description: typeof charge.description === 'string' ? charge.description : null,
    utilityType: toBillingUtilityType(charge.utilityType, false) as Exclude<BillingUtilityType, 'other'> | null,
}));

const mapPaymentHistory = (value: unknown): BillPaymentAllocation[] => asRecordArray(value)
    .map((payment) => ({
        transactionId: toInteger(payment.transactionId),
        allocationId: toInteger(payment.allocationId),
        amount: toAmount(payment.amount),
        paymentDate: typeof payment.paymentDate === 'string' ? payment.paymentDate : null,
        referenceNumber: typeof payment.referenceNumber === 'string' ? payment.referenceNumber : null,
        notes: typeof payment.notes === 'string' ? payment.notes : null,
        recordedByStaffId: toNullableInteger(payment.recordedByStaffId),
        recordedBy: typeof payment.recordedBy === 'string' && payment.recordedBy.trim() ? payment.recordedBy : null,
        recordedAt: typeof payment.recordedAt === 'string' ? payment.recordedAt : null,
        utilityType: toBillingUtilityType(payment.utilityType, true),
    }))
    .filter((payment) => payment.transactionId > 0 && payment.allocationId > 0);

export const mapMonthlyBillRow = (row: MonthlyBillBalanceRow): MonthlyBillBalance => {
    const normalizedStatus = row.status?.toLowerCase().trim() as BillingStatus;
    return {
        monthlyBillId: toInteger(row.monthly_bill_id),
        billingCycleId: toNullableInteger(row.billing_cycle_id),
        businessOwnerId: toInteger(row.business_owner_id),
        businessId: toInteger(row.business_id),
        stallNumber: row.stall_number ?? '',
        billingMonth: row.billing_month ?? '',
        dueDate: row.due_date ?? '',
        ownerName: row.owner_name ?? '',
        businessName: row.business_name ?? '',
        issuedAt: row.issued_at ?? '',
        totalAmount: toAmount(row.total_amount),
        rentAmount: toAmount(row.rent_amount),
        electricityAmount: toAmount(row.electricity_amount),
        waterAmount: toAmount(row.water_amount),
        otherAmount: toAmount(row.other_amount),
        appliedAmount: toAmount(row.applied_amount),
        balance: toAmount(row.balance),
        status: BILLING_STATUSES.has(normalizedStatus) ? normalizedStatus : 'pending',
        isArrears: row.is_arrears === true,
        chargeBreakdown: mapCharges(row.charge_breakdown),
        paymentHistory: mapPaymentHistory(row.payment_history),
    };
};

const roundCurrency = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;

const manilaDateString = (): string => {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Manila',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).formatToParts(new Date());
    const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '';
    return `${value('year')}-${value('month')}-${value('day')}`;
};

const parseDateParts = (value: string): [number, number, number] | null => {
    const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
    if (!match) return null;
    const parts: [number, number, number] = [Number(match[1]), Number(match[2]), Number(match[3])];
    return parts.every(Number.isSafeInteger) ? parts : null;
};

const overdueChargeMonths = (dueDate: string, asOfDate: string): number => {
    const due = parseDateParts(dueDate);
    const asOf = parseDateParts(asOfDate);
    if (!due || !asOf || asOfDate <= dueDate.slice(0, 10)) return 0;
    const calendarMonths = (asOf[0] - due[0]) * 12 + asOf[1] - due[1];
    const completedMonthlySteps = Math.max(0, calendarMonths - (asOf[2] <= due[2] ? 1 : 0));
    return Math.min(36, 1 + completedMonthlySteps);
};

export const calculateUtilityPenalty = (
    bill: MonthlyBillBalance,
    asOfDate: string = manilaDateString(),
    utilityType?: ChargeableUtilityType,
): UtilityPenaltyBreakdown => {
    const combinedUtilityAmount = roundCurrency(bill.rentAmount + bill.waterAmount + bill.electricityAmount);
    const utilityAmounts: Record<ChargeableUtilityType, number> = {
        rent: bill.rentAmount,
        water: bill.waterAmount,
        electricity: bill.electricityAmount,
    };
    const originalUtilityAmount = roundCurrency(
        utilityType ? utilityAmounts[utilityType] : combinedUtilityAmount,
    );
    const typedAllocations = bill.paymentHistory.filter((allocation) => allocation.utilityType !== null);
    const utilityApplied = typedAllocations.length > 0
        ? typedAllocations
            .filter((allocation) => utilityType
                ? allocation.utilityType === utilityType
                : allocation.utilityType === 'rent'
                    || allocation.utilityType === 'water'
                    || allocation.utilityType === 'electricity')
            .reduce((sum, allocation) => sum + allocation.amount, 0)
        : utilityType && combinedUtilityAmount > 0
            ? roundCurrency(
                Math.min(bill.appliedAmount, combinedUtilityAmount)
                * (originalUtilityAmount / combinedUtilityAmount),
            )
            : Math.min(bill.appliedAmount, originalUtilityAmount);
    const unpaidPrincipal = roundCurrency(Math.max(originalUtilityAmount - utilityApplied, 0));
    const interestMonths = unpaidPrincipal <= 0
        ? 0
        : overdueChargeMonths(bill.dueDate, asOfDate);
    const surcharge = interestMonths > 0 ? roundCurrency(originalUtilityAmount * 0.25) : 0;
    const interest = interestMonths > 0 ? roundCurrency(originalUtilityAmount * 0.02 * interestMonths) : 0;
    const additional36MonthCharge = interestMonths >= 36 ? roundCurrency(originalUtilityAmount * 0.72) : 0;
    const totalPenalty = roundCurrency(surcharge + interest + additional36MonthCharge);

    return {
        originalUtilityAmount,
        unpaidPrincipal,
        surcharge,
        interest,
        additional36MonthCharge,
        totalUtilityBalance: roundCurrency(unpaidPrincipal + totalPenalty),
        interestMonths,
        totalPenalty,
    };
};

export const buildBillingSummary = (bills: MonthlyBillBalance[], focus: BillingFocus = {}): BillingSummary | null => {
    if (bills.length === 0) return null;
    const sorted = [...bills].sort((first, second) => (
        second.billingMonth.localeCompare(first.billingMonth) || second.monthlyBillId - first.monthlyBillId
    ));
    const currentBill = sorted[0];
    const arrearsBills = sorted.filter((bill) => bill.isArrears && bill.balance > 0);
    const arrearsAmount = arrearsBills.reduce((sum, bill) => sum + bill.balance, 0);
    const focusedBill = (focus.billingCycleId
        ? sorted.find((bill) => bill.billingCycleId === focus.billingCycleId)
        : undefined) ?? (focus.billingMonth
        ? sorted.find((bill) => bill.billingMonth === focus.billingMonth)
        : undefined);
    return {
        currentBill,
        arrearsBills,
        arrearsAmount,
        totalOutstanding: currentBill.balance + arrearsAmount,
        focusedBillId: focusedBill?.monthlyBillId ?? null,
    };
};

export const fetchBillingBills = async (scope: BillingScope): Promise<MonthlyBillBalance[]> => {
    if (!scope.businessId) return [];
    if (!isSupabaseConfigured || !supabase) throw new Error('Supabase is not configured.');
    const { data, error } = await supabase.rpc('get_pos_billing_balances', {
        p_business_id: scope.businessId,
    });
    if (error) {
        debugError('billing-lease', 'failed to fetch monthly bill balances', { message: error.message });
        throw error;
    }
    return ((data ?? []) as unknown as MonthlyBillBalanceRow[]).map(mapMonthlyBillRow);
};

export const fetchBillingSummary = async (scope: BillingScope, focus: BillingFocus = {}): Promise<BillingSummary | null> => (
    buildBillingSummary(await fetchBillingBills(scope), focus)
);

export const buildPaymentHistory = (bills: MonthlyBillBalance[]): PaymentHistoryEntry[] => {
    const transactions = new Map<number, PaymentHistoryEntry>();
    bills.forEach((bill) => bill.paymentHistory.forEach((allocation) => {
        const existing = transactions.get(allocation.transactionId);
        const allocations = [
            ...(existing?.allocations ?? []),
            {
                allocationId: allocation.allocationId,
                monthlyBillId: bill.monthlyBillId,
                billingMonth: bill.billingMonth,
                utilityType: allocation.utilityType,
                amount: allocation.amount,
            },
        ].sort((first, second) => (
            second.billingMonth.localeCompare(first.billingMonth)
            || second.allocationId - first.allocationId
        ));
        transactions.set(allocation.transactionId, {
            paymentId: allocation.transactionId,
            amount: (existing?.amount ?? 0) + allocation.amount,
            paidAt: existing?.paidAt ?? allocation.paymentDate,
            referenceNumber: existing?.referenceNumber ?? allocation.referenceNumber,
            notes: existing?.notes ?? allocation.notes,
            recordedBy: existing?.recordedBy ?? allocation.recordedBy,
            recordedAt: existing?.recordedAt ?? allocation.recordedAt,
            allocations,
        });
    }));
    return Array.from(transactions.values()).sort((first, second) => (
        (second.paidAt ?? '').localeCompare(first.paidAt ?? '') || second.paymentId - first.paymentId
    ));
};

export const fetchPaymentHistory = async (scope: BillingScope): Promise<PaymentHistoryEntry[]> => (
    buildPaymentHistory(await fetchBillingBills(scope))
);
