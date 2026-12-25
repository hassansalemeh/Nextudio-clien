import { useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import styles from '../Books.module.css'
import type { ListRow } from '../entryRows'
import { moneyAccounts } from '../moneyAccounts'
import type { BooksData } from '../types'
import EntryForm from './EntryForm'
import EntryList from './EntryList'

// Money in or money out: the form, the dates and filters of the list, then the lines with their total. Edit on a
// line opens the form on top with the line in it.
function MoneyTab({ direction, data }: { direction: 'in' | 'out'; data: BooksData }) {
  // goes up after every save, so that the list (and its total) loads again
  const [version, setVersion] = useState(0)
  const [editing, setEditing] = useState<ListRow | null>(null)
  // what the form says when it opens again after a save
  const [notice, setNotice] = useState('')
  // a new form after each save or edit: changing the key empties it
  const [formKey, setFormKey] = useState(0)
  const card = useRef<HTMLDivElement | null>(null)
  // what another screen asked the form to open with (an invoice, an employee, a statement line): used once
  const [searchParams, setSearchParams] = useSearchParams()

  async function refresh() {
    setVersion((current) => current + 1)
    await data.reload()
  }

  function openForm(row: ListRow | null, said: string) {
    setEditing(row)
    setNotice(said)
    setFormKey((key) => key + 1)
  }

  function edit(row: ListRow) {
    openForm(row, '')
    card.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  // the example of a project account in the sentence is the first one the books have, by its short name
  const example = moneyAccounts(data.accounts).find((a) => a.project_id !== null)?.name.split(' ')[0] ?? ''

  return (
    <>
      <h1>{direction === 'in' ? 'Money in' : 'Money out'}</h1>
      <p className={styles.sub}>
        {direction === 'in'
          ? `A client pays a fee, pays back a cost, partners put money in, or a client pays site money into a project account. For site money${example ? ` (for example ${example})` : ''}, pick the project under "Into account": the type and project fill themselves.`
          : 'Any expense paid from the safe, Whish, the bank, the card, or a site cost paid from a project account.'}
      </p>
      <div className="card" ref={card}>
        <EntryForm key={formKey} direction={direction} data={data} editing={editing} onCancelEdit={() => openForm(null, '')} notice={notice} onSaved={(_entry, said) => { if ([...searchParams.keys()].length > 0) setSearchParams({}, { replace: true }); openForm(null, said); refresh() }} />
      </div>
      <EntryList kind={direction} title={direction === 'in' ? 'Money in' : 'Money out'} data={data} version={version} onChanged={refresh} onEdit={edit} />
    </>
  )
}

export default MoneyTab
