// A sale that fails. Run it with: DATABASE_URL=postgres://... npx halfsaved -- node examples/shop.js
import { addPoints, close, prepare, transaction } from './database.js'

await prepare()

/** The points should only exist if the payment works. */
async function sell(customer) {
  await transaction(async (tx) => {
    await tx.query('insert into shop_orders(customer) values ($1)', [customer])
    await addPoints(customer, 10)
    throw new Error('the card was refused')
  })
}

/** The error of a repeated coupon is ignored, but PostgreSQL has already given up on it all. */
async function sellWithCoupon(customer) {
  await transaction(async (tx) => {
    await tx.query('insert into shop_orders(customer) values ($1)', [customer])
    await tx.query("insert into shop_coupons(code) values ('WELCOME')").catch(() => {})
  })
  console.log(`Thank you, ${customer}!`)
}

await sell('ana').catch((error) => console.log(`Not sold: ${error.message}`))
await sellWithCoupon('bia')
await sellWithCoupon('caio')
await close()
