import { useState } from 'react'
import { CloseIcon, PencilIcon } from '../../../shared/components/icons'
import Spinner from '../../../shared/components/Spinner'
import { useToast } from '../../../shared/components/Toast'
import { getErrorMessage } from '../../../shared/lib/apiError'
import { booksPost, booksPut } from '../api'
import { ACCOUNT_KIND_LABELS, money, MONEY_TYPE_LABELS, REPORT_GROUP_LABELS } from '../format'
import type { Account, BooksData, Category } from '../types'
import CompanyDetailsCard from './CompanyDetailsCard'
import NewProjectCard from './NewProjectCard'
import NumberingCard from './NumberingCard'

const INCOME_GROUPS = ['fees', 'paid_back', 'other_income']
const COST_GROUPS = ['staff', 'office', 'sub_consultants', 'client_costs', 'bank', 'other_costs']
const EMPTY_ACCOUNT = { code: '', name: '', kind: 'money', money_type: 'cash', report_group: '', external_number: '', is_active: true }
const EMPTY_CATEGORY = { name: '', direction: 'out', account_id: '', to_project_account: false, needs_project: false, records_payment: false, is_active: true, position: 0 }

// The chart of accounts and the categories are the company's own data: the codes are typed here, never built in.
function SettingsTab({ data }: { data: BooksData }) {
  const toast = useToast()
  const [accountId, setAccountId] = useState<string | null>(null)
  const [account, setAccount] = useState(EMPTY_ACCOUNT)
  const [categoryId, setCategoryId] = useState<string | null>(null)
  const [category, setCategory] = useState(EMPTY_CATEGORY)
  const [saving, setSaving] = useState('')
  const [accountError, setAccountError] = useState('')
  const [categoryError, setCategoryError] = useState('')

  function editAccount(row: Account) {
    setAccountId(row.id)
    setAccount({ code: row.code, name: row.name, kind: row.kind, money_type: row.money_type ?? 'cash', report_group: row.report_group ?? '', external_number: row.external_number ?? '', is_active: row.is_active })
    setAccountError('')
  }

  function editCategory(row: Category) {
    setCategoryId(row.id)
    setCategory({ name: row.name, direction: row.direction, account_id: row.account_id ?? '', to_project_account: row.to_project_account, needs_project: row.needs_project, records_payment: row.records_payment, is_active: row.is_active, position: row.position })
    setCategoryError('')
  }

  async function saveAccount(event: React.FormEvent) {
    event.preventDefault()
    setAccountError('')
    if (!account.code.trim() || !account.name.trim()) return setAccountError('Enter the code and the name.')
    const hasGroup = account.kind === 'income' || account.kind === 'expense'
    if (hasGroup && !account.report_group) return setAccountError('Choose the profit-and-loss heading.')
    const editing = data.accounts.find((row) => row.id === accountId)
    const body = {
      code: account.code,
      name: account.name,
      kind: account.kind,
      money_type: account.kind === 'money' ? account.money_type : null,
      report_group: hasGroup ? account.report_group : null,
      project_id: editing?.project_id ?? null,
      external_number: account.external_number || null,
      is_active: account.is_active,
    }
    setSaving('account')
    try {
      if (accountId) await booksPut(`/accounts/${accountId}`, body)
      else await booksPost('/accounts', body)
      toast.success('Account saved.')
      setAccountId(null)
      setAccount(EMPTY_ACCOUNT)
      await data.reload()
    } catch (err) {
      setAccountError(getErrorMessage(err, 'Could not save the account.'))
    } finally {
      setSaving('')
    }
  }

  async function saveCategory(event: React.FormEvent) {
    event.preventDefault()
    setCategoryError('')
    if (!category.name.trim()) return setCategoryError('Enter the name.')
    if (!category.to_project_account && !category.account_id) return setCategoryError('Choose the account this category posts to.')
    const body = { ...category, account_id: category.to_project_account ? null : category.account_id, needs_project: category.needs_project || category.to_project_account, records_payment: category.direction === 'in' && category.records_payment }
    setSaving('category')
    try {
      if (categoryId) await booksPut(`/categories/${categoryId}`, body)
      else await booksPost('/categories', body)
      toast.success('Category saved.')
      setCategoryId(null)
      setCategory(EMPTY_CATEGORY)
      await data.reload()
    } catch (err) {
      setCategoryError(getErrorMessage(err, 'Could not save the category.'))
    } finally {
      setSaving('')
    }
  }

  const groups = account.kind === 'income' ? INCOME_GROUPS : COST_GROUPS
  const postable = data.accounts.filter((row) => row.is_active && (category.direction === 'in' ? ['income', 'partners', 'pass_through'] : ['expense', 'partners', 'pass_through']).includes(row.kind))

  return (
    <>
      <CompanyDetailsCard />
      <NumberingCard />
      <NewProjectCard data={data} />
      <div className="card entry-panel">
        <h2>{accountId ? 'Change account' : 'Add an account'}</h2>
        <form onSubmit={saveAccount} noValidate>
          <div className="form-grid">
            <label className="form-field">Code<input value={account.code} onChange={(e) => setAccount({ ...account, code: e.target.value })} /></label>
            <label className="form-field">Name<input value={account.name} onChange={(e) => setAccount({ ...account, name: e.target.value })} /></label>
            <label className="form-field">
              Kind
              <select value={account.kind} onChange={(e) => setAccount({ ...account, kind: e.target.value, report_group: '' })}>
                {Object.entries(ACCOUNT_KIND_LABELS).filter(([kind]) => kind !== 'project' || account.kind === 'project').map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
              </select>
            </label>
            {account.kind === 'money' && (
              <label className="form-field">
                Type
                <select value={account.money_type} onChange={(e) => setAccount({ ...account, money_type: e.target.value })}>
                  {Object.entries(MONEY_TYPE_LABELS).map(([type, label]) => <option key={type} value={type}>{label}</option>)}
                </select>
              </label>
            )}
            {(account.kind === 'income' || account.kind === 'expense') && (
              <label className="form-field">
                Profit-and-loss heading
                <select value={account.report_group} onChange={(e) => setAccount({ ...account, report_group: e.target.value })}>
                  <option value="">Choose</option>
                  {groups.map((group) => <option key={group} value={group}>{REPORT_GROUP_LABELS[group]}</option>)}
                </select>
              </label>
            )}
            {account.kind === 'money' && <label className="form-field">Number on its statements (optional)<input value={account.external_number} onChange={(e) => setAccount({ ...account, external_number: e.target.value })} /></label>}
          </div>
          <label className="payment-apply"><input type="checkbox" checked={account.is_active} onChange={(e) => setAccount({ ...account, is_active: e.target.checked })} /><span>In use</span></label>
          <div className="edit-actions">
            <button type="submit" className="btn-primary" disabled={saving === 'account'}>{saving === 'account' && <Spinner />} {accountId ? 'Save account' : 'Add account'}</button>
            {accountId && <button type="button" className="btn-sm btn-ghost" onClick={() => { setAccountId(null); setAccount(EMPTY_ACCOUNT) }}><CloseIcon /> Cancel</button>}
          </div>
          {accountError && <p className="error-message">{accountError}</p>}
        </form>
      </div>

      <div className="card">
        <h2>Chart of accounts</h2>
        <p className="empty-state">Project accounts are made automatically the first time client money arrives for a project. Their code can be changed here.</p>
        <table className="data-table">
          <thead><tr><th>Code</th><th>Name</th><th>Kind</th><th className="num">Balance</th><th></th></tr></thead>
          <tbody>
            {data.accounts.map((row) => (
              <tr key={row.id} className={row.is_active ? undefined : 'row-cancelled'}>
                <td data-label="Code">{row.code}</td>
                <td data-label="Name">{row.name}</td>
                <td data-label="Kind">{ACCOUNT_KIND_LABELS[row.kind]}<div className="stat-note">{row.kind === 'money' ? MONEY_TYPE_LABELS[row.money_type ?? ''] : REPORT_GROUP_LABELS[row.report_group ?? '']}</div></td>
                <td data-label="Balance" className="num">{money(row.balance)}</td>
                <td data-label="Actions"><button type="button" className="btn-sm btn-ghost" onClick={() => { editAccount(row); window.scrollTo({ top: 0, behavior: 'smooth' }) }}><PencilIcon /> Change</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="card entry-panel">
        <h2>{categoryId ? 'Change category' : 'Add a category'}</h2>
        <form onSubmit={saveCategory} noValidate>
          <div className="form-grid">
            <label className="form-field">Name<input value={category.name} onChange={(e) => setCategory({ ...category, name: e.target.value })} /></label>
            <label className="form-field">
              For
              <select value={category.direction} onChange={(e) => setCategory({ ...category, direction: e.target.value, account_id: '' })}>
                <option value="in">Money in</option>
                <option value="out">Money out</option>
              </select>
            </label>
            {!category.to_project_account && (
              <label className="form-field">
                Posts to
                <select value={category.account_id} onChange={(e) => setCategory({ ...category, account_id: e.target.value })}>
                  <option value="">Select an account</option>
                  {postable.map((row) => <option key={row.id} value={row.id}>{row.code} · {row.name}</option>)}
                </select>
              </label>
            )}
            <label className="form-field">Order in the list<input type="number" min="0" value={category.position} onChange={(e) => setCategory({ ...category, position: Number(e.target.value) || 0 })} /></label>
          </div>
          <label className="payment-apply"><input type="checkbox" checked={category.to_project_account} onChange={(e) => setCategory({ ...category, to_project_account: e.target.checked })} /><span>Client money for site work: posts to the project's own account ({category.direction === 'in' ? 'client site money in' : 'site costs paid'})</span></label>
          <label className="payment-apply"><input type="checkbox" checked={category.needs_project || category.to_project_account} disabled={category.to_project_account} onChange={(e) => setCategory({ ...category, needs_project: e.target.checked })} /><span>Always needs a project</span></label>
          {category.direction === 'in' && !category.to_project_account && <label className="payment-apply"><input type="checkbox" checked={category.records_payment} onChange={(e) => setCategory({ ...category, records_payment: e.target.checked })} /><span>A fee: also saves a payment on the project (so it can pay an invoice)</span></label>}
          <label className="payment-apply"><input type="checkbox" checked={category.is_active} onChange={(e) => setCategory({ ...category, is_active: e.target.checked })} /><span>In use</span></label>
          <div className="edit-actions">
            <button type="submit" className="btn-primary" disabled={saving === 'category'}>{saving === 'category' && <Spinner />} {categoryId ? 'Save category' : 'Add category'}</button>
            {categoryId && <button type="button" className="btn-sm btn-ghost" onClick={() => { setCategoryId(null); setCategory(EMPTY_CATEGORY) }}><CloseIcon /> Cancel</button>}
          </div>
          {categoryError && <p className="error-message">{categoryError}</p>}
        </form>
      </div>

      <div className="card">
        <h2>Categories</h2>
        <table className="data-table">
          <thead><tr><th>Category</th><th>For</th><th>Posts to</th><th></th></tr></thead>
          <tbody>
            {data.categories.map((row) => (
              <tr key={row.id} className={row.is_active ? undefined : 'row-cancelled'}>
                <td data-label="Category">{row.name}</td>
                <td data-label="For">{row.direction === 'in' ? 'Money in' : 'Money out'}</td>
                <td data-label="Posts to">{row.to_project_account ? "The project's account" : `${row.account_code} · ${row.account_name}`}<div className="stat-note">{[row.needs_project && 'needs a project', row.records_payment && 'saves a payment'].filter(Boolean).join(' · ')}</div></td>
                <td data-label="Actions"><button type="button" className="btn-sm btn-ghost" onClick={() => editCategory(row)}><PencilIcon /> Change</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}

export default SettingsTab
