import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

async function moduleFrom(file) {
  const bundle = await build({ entryPoints: [file], bundle: true, format: 'esm', write: false })
  return import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'))
}

const { evalFn, validateExpr } = await moduleFrom('src/engine/expr.ts')
const { readEvents } = await moduleFrom('src/engine/stream.ts')

test('powers, implicit multiplication and unary minus', () => {
  for (const [expression, x, expected] of [
    ['-x^2', 3, -9], ['(-x)**2', 3, 9], ['2^-2', 0, .25],
    ['2^3^2', 0, 512], ['2x + 1', 4, 9], ['x(x+1)', 3, 12],
    ['2(x+1)(x-1)', 3, 16], ['sin(π/2)', 0, 1],
  ]) assert.equal(evalFn(expression, x), expected)
})

test('incomplete or malformed expressions fail validation', () => {
  for (const source of ['1.2.3', '2+', 'x)', 'x 2', '1 2', 'sin(']) {
    assert.equal(validateExpr(source).ok, false)
  }
  assert.equal(validateExpr('1/(x-1)').ok, true)
})

test('stream survives arbitrary UTF-8 boundaries and final line without newline', async () => {
  const body = '{"type":"progress","hint":"第一段"}\r\n\n{"type":"done","lesson":{}}'
  const response = new Response(new ReadableStream({
    start(controller) {
      for (const byte of new TextEncoder().encode(body)) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    },
  }))
  const rows = []
  for await (const event of readEvents(response)) rows.push(event)
  assert.deepEqual(rows, [{ type: 'progress', hint: '第一段' }, { type: 'done', lesson: {} }])
})

test('an error cannot be mistaken for a completed lesson', async () => {
  await assert.rejects(async () => {
    for await (const _ of readEvents(new Response('{"type":"error","message":"服务中断"}'))) {
      assert.fail('unexpected data')
    }
  }, /服务中断/)
})
