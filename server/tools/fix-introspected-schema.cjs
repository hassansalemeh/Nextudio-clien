// Runs between `prisma db pull` and `prisma generate` (see the prisma:db-pull script in package.json).
//
// Prisma's introspection reads the money_locations -> projects link as one-to-one and then refuses its
// own output ("A one-to-one relation must use unique fields on the defining side"). A project can have
// several money locations, so the projects side must be a list. This re-applies that one-word fix every
// time, instead of someone having to remember to do it by hand after each pull.
const fs = require('fs')
const path = require('path')

const schemaPath = path.join(__dirname, '..', 'prisma', 'schema.prisma')
const before = fs.readFileSync(schemaPath, 'utf8')
const after = before.replace(
  /^(\s*money_locations_money_locations_organization_id_project_idToprojects\s+)money_locations\?/m,
  '$1money_locations[]'
)
if (after !== before) {
  fs.writeFileSync(schemaPath, after)
  console.log('fix-introspected-schema: projects -> money_locations set back to one-to-many')
} else {
  console.log('fix-introspected-schema: nothing to fix')
}
