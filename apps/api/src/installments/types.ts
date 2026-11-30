export interface CreateInstallmentPlanInput {
  title: string;
  notes: string;
  total_amount: string;
  down_payment: string;
  installments_count: number;
  frequency: "WEEKLY" | "MONTHLY" | "CUSTOM";
  start_date: string;
  first_due_date: string;
  custom_due_dates?: string[];
  down_payment_account_id?: string;
  down_payment_date?: string;
}

export interface UpdateInstallmentPlanInput {
  title?: string;
  notes?: string;
}

export interface PayInstallmentInput {
  schedule_id: string;
  amount: string;
  account_id: string;
  paid_at: string;
  idempotency_key: string;
  note: string;
}
