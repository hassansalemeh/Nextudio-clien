import { useLoadData } from '../../../shared/hooks/useLoadData'
import { localDateString } from '../../../shared/lib/timeUtils'
import { booksGet, query } from '../api'
import styles from '../Books.module.css'
import { money } from '../format'
import type { BooksData, Category } from '../types'
import CompanyDetailsCard from './CompanyDetailsCard'

type MoneyAccounts = { imported_last_day: string | null; accounts: { account_id: string; code: string; name: string; closing: string; imported_closing: string | null }[] }

// The company's details on documents, and the lists every entry page uses: the money accounts, the projects, and
// what each kind of money in and money out posts to.
function SettingsTab({ data }: { data: BooksData }) {
  const today = localDateString()
  const list = useLoadData(() => booksGet<MoneyAccounts>(`/reports/money-accounts${query({ from: `${data.year}-01-01`, to: today })}`, 'Could not load the accounts.'), [today], 'Could not load the accounts.')
  // the closing of the books that were imported, under their year; without such books, what each account holds today
  const importedYear = list.data?.imported_last_day?.slice(0, 4) ?? null
  const clientMoney = data.accounts.find((account) => account.kind === 'project')
  const postsTo = (category: Category) => (category.to_project_account ? `${clientMoney ? clientMoney.code.slice(0, 4) + ' ' : ''}client money held` : (category.account_code ?? ''))
  // in the order they were added
  const projects = data.projects
  // a money-out category that posts to the client money held is the one the imported history's site costs carry:
  // it is not one to pick, and is not listed
  const categories = (direction: Category['direction']) => data.categories.filter((category) => category.direction === direction && category.is_active && !(direction === 'out' && category.to_project_account))

  return (
    <>
      <h1>Settings</h1>
      <p className={styles.sub}>Your company details on documents, and the lists every entry page uses.</p>
      <CompanyDetailsCard />
      <div className={styles.grid2}>
        <div className="card">
          <h2>Accounts</h2>
          {list.error && <p className="error-message">{list.error}</p>}
          <div className={styles.scroll}>
            <table className="data-table">
              <thead><tr><th>Code</th><th>Account</th><th className="num">{importedYear ? `${importedYear} closing` : 'Today'}</th></tr></thead>
              <tbody>
                {(list.data?.accounts ?? []).map((account) => (
                  <tr key={account.account_id}><td>{account.code}</td><td>{account.name}</td><td className="num">{money(importedYear ? (account.imported_closing ?? '0') : account.closing)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <div className="card">
          <h2>Projects</h2>
          <div className={styles.scroll}>
            <table className="data-table"><tbody>{projects.map((project) => <tr key={project.id}><td>{project.name}</td></tr>)}</tbody></table>
          </div>
        </div>
      </div>
      <div className={styles.grid2}>
        <div className="card">
          <h2>Money in types</h2>
          <div className={styles.scroll}>
            <table className="data-table">
              <thead><tr><th>Type</th><th>Posts to</th></tr></thead>
              <tbody>{categories('in').map((category) => <tr key={category.id}><td>{category.name}</td><td>{postsTo(category)}</td></tr>)}</tbody>
            </table>
          </div>
        </div>
        <div className="card">
          <h2>Money out categories</h2>
          <div className={styles.scroll}>
            <table className="data-table">
              <thead><tr><th>Category</th><th>Posts to</th></tr></thead>
              <tbody>{categories('out').map((category) => <tr key={category.id}><td>{category.name}</td><td>{postsTo(category)}</td></tr>)}</tbody>
            </table>
          </div>
        </div>
      </div>
      <div className="card">
        <h2>Where entries are saved</h2>
        <p>In the shared database of this page: everyone who opens it sees the same entries.</p>
      </div>
    </>
  )
}

export default SettingsTab
