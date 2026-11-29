import React, { useEffect, useMemo } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { useApp } from '../context/AppContext';
import type { Customer } from '../types';
import {
  buildDefaultMonthPlan,
  canApproveForecasts,
  currentMonthKey,
  isWeekForecast,
  weekIndexForDate,
  weekLabel,
} from '../services/forecastService';
import { formatCurrency } from '../services/invoiceService';
import { resolveCustomerBalanceValue, resolveCustomerDuesValue } from '../services/customerDues';
import { statusDefOf } from '../services/customerStatus';
import '../styles/forecast-board.css';

/**
 * كارت العميل في شاشة الزيارة والتحصيل:
 * المديونية والمستحقات، والتوقع الشهري والأسبوعي لو متحطين، مع علامة صح لما
 * المتوقع يتحصّل. قراءة فقط. المندوب بيشوف التوقع المعتمد بس، والمشرف والمدير
 * والإدارة بيشوفوا أي توقع مكتوب.
 */
export default function CustomerWeekForecastCard({ customer }: { customer: Customer }) {
  const {
    currentUser,
    forecasts,
    forecastPlans,
    loadForecastsForMonth,
    customerComments,
    loadCustomerComments,
    visits,
  } = useApp();

  const monthKey = currentMonthKey();

  useEffect(() => {
    loadForecastsForMonth(monthKey);
    loadCustomerComments();
  }, [monthKey, loadForecastsForMonth, loadCustomerComments]);

  const info = useMemo(() => {
    const plan =
      forecastPlans.find((p) => p.id === monthKey) ||
      buildDefaultMonthPlan(Number(monthKey.slice(0, 4)), Number(monthKey.slice(5, 7)), currentUser?.name);
    const today = new Date().toISOString().slice(0, 10);
    const weekIdx = weekIndexForDate(plan, today) || 0;
    const week = plan.weeks.find((w) => w.index === weekIdx) || null;

    const seeAll = canApproveForecasts(currentUser);
    const mine = (forecasts || []).filter(
      (f) =>
        f.monthKey === monthKey &&
        (f.customerId === customer.id || (!!customer.code && f.customerCode === customer.code)) &&
        (seeAll || f.status === 'approved')
    );
    const weekRec = week ? mine.find((f) => isWeekForecast(f) && f.weekIndex === week.index) : undefined;
    const monthRec = mine.find((f) => !isWeekForecast(f));

    const customerVisits = (visits || []).filter(
      (v) =>
        (v.customerId === customer.id || (!!customer.code && v.customerCode === customer.code)) &&
        !(v as any).isArchived &&
        !(v as any).isReturn
    );
    const sumIn = (from: string, to: string) =>
      customerVisits
        .filter((v) => {
          const d = String(v.date || '').slice(0, 10);
          return d >= from && d <= to;
        })
        .reduce((sum, v) => sum + (Number(v.collectedAmount) || 0), 0);

    const monthCollected = sumIn(plan.monthStart, plan.monthEnd);
    const weekCollected = week ? sumIn(week.start, week.end) : 0;

    return { week, weekRec, monthRec, monthCollected, weekCollected };
  }, [forecasts, forecastPlans, visits, customer, currentUser, monthKey]);

  const comment = (customerComments || []).find((c) => c.customerCode && c.customerCode === customer.code);
  const status = statusDefOf(comment);

  const balance = resolveCustomerBalanceValue(customer) || 0;
  const dues = resolveCustomerDuesValue(customer) || 0;
  const monthExpected = Number(info.monthRec?.collectionForecast) || 0;
  const weekExpected = Number(info.weekRec?.collectionForecast) || 0;
  const pendingApproval =
    (info.weekRec && info.weekRec.status !== 'approved') || (info.monthRec && info.monthRec.status !== 'approved');

  const tile = (
    cls: string,
    label: string,
    value: number,
    expected?: number,
    collected?: number
  ) => {
    const done = !!expected && expected > 0 && (collected || 0) >= expected;
    const pct = expected && expected > 0 ? Math.min(100, Math.round(((collected || 0) / expected) * 100)) : 0;
    return (
      <div className={`fw2-tile ${cls}`}>
        <span className="fw2-l">{label}</span>
        <b className="fw2-v">{formatCurrency(value)}</b>
        {expected !== undefined && expected > 0 && (
          done ? (
            <span className="fw2-ok"><CheckCircle2 className="w-3.5 h-3.5" /> تم تحصيل المتوقع</span>
          ) : (
            <>
              <span className="fw2-bar"><i style={{ width: `${pct}%` }} /></span>
              <span className="fw2-s">محصّل {formatCurrency(collected || 0)} ({pct}%)</span>
            </>
          )
        )}
      </div>
    );
  };

  return (
    <div className="fw2" dir="rtl">
      <div className="fw2-top">
        <span>الحساب وتوقع التحصيل</span>
        {status && <span className="fw2-chip">{status.label}{status.sub ? ` · ${status.sub}` : ''}</span>}
      </div>
      <div className="fw2-grid">
        {tile('fw2-debt', 'المديونية', balance)}
        {tile('fw2-due', 'المستحقات', dues)}
        {monthExpected > 0 && tile('fw2-month', 'المتوقع الشهري', monthExpected, monthExpected, info.monthCollected)}
        {weekExpected > 0 &&
          info.week &&
          tile('fw2-week', `المتوقع ${weekLabel(info.week)}`, weekExpected, weekExpected, info.weekCollected)}
      </div>
      {monthExpected <= 0 && weekExpected <= 0 && (
        <div className="fw2-note">لا يوجد توقع تحصيل {seeNote(currentUser)} للعميل ده حالياً.</div>
      )}
      {status && !status.includedInForecast && (
        <div className="fw2-note">حالة العميل ({status.label}) بتتتابع ومش داخلة في هدف التحصيل المتوقع.</div>
      )}
      {pendingApproval && <div className="fw2-note">فيه توقع لسه مش معتمد.</div>}
    </div>
  );
}

function seeNote(user: any): string {
  return canApproveForecasts(user) ? '' : 'معتمد';
}
