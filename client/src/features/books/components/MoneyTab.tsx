import { useState } from 'react'
import { useToast } from '../../../shared/components/Toast'
import styles from '../Books.module.css'
import { money } from '../format'
import type { BooksData, Entry } from '../types'
import EntryForm from './EntryForm'
import EntryList from './EntryList'

// Money in or money out: the form, the dates and filters of the list, then the lines with their total
function MoneyTab({ direction, data }: { direction: 'in' | 'out'; data: BooksData }) {
  const toast = useToast()
  // goes up after every save, so that the list (and its total) loads again
  const [version, setVersion] = useState(0)

  async function refresh() {
    setVersion((current) => current + 1)
    await data.reload()
  }

  function saved(entry: Entry) {
    if (entry.fee_amount && Number(entry.fee_amount) > 0) toast.success(`Nextudio fee charged to the project: ${money(entry.fee_amount)} (${Number(entry.fee_percent)}%). It stays in the project account until it is moved.`)
    refresh()
  }

  return (
    <>
      <h1>{direction === 'in' ? 'Money in' : 'Money out'}</h1>
      <p className={styles.sub}>
        {direction === 'in'
          ? 'A client pays a fee, pays back a cost, partners put money in, or a client pays site money into a project account. For site money, pick the project under "Into account": the type and project fill themselves.'
          : 'Any expense paid from the safe, Whish, the bank, the card, or a site cost paid from a project account.'}
      </p>
      <div className="card">
        <EntryForm direction={direction} data={data} onSaved={saved} />
      </div>
      <EntryList kind={direction} title={direction === 'in' ? 'Money in' : 'Money out'} data={data} version={version} onChanged={refresh} />
    </>
  )
}

export default MoneyTab
