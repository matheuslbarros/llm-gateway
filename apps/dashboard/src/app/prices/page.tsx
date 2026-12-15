import { EmptyState, ErrorState } from "@/components/error-state";
import { PriceForm } from "@/components/price-form";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TBody, Td, THead, Th, Tr } from "@/components/ui/table";
import { api } from "@/lib/api";
import { load } from "@/lib/load";

export const dynamic = "force-dynamic";

function dollars(value: number): string {
  return `$${value}`;
}

export default async function PricesPage() {
  const prices = await load(api.listPrices);
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Prices</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          Costs come from this table, in US dollars per million tokens. The gateway ships with no
          prices, so copy them from your provider's pricing page. A name also covers the dated
          versions that start with it, and a new price fills in earlier calls that had none. The
          context window is optional: with it, prompts close to filling it show as issues.
        </p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Add or change a price</CardTitle>
        </CardHeader>
        <CardContent>
          <PriceForm />
        </CardContent>
      </Card>
      {!prices.ok ? (
        <ErrorState title="Can't load prices" message={prices.message} />
      ) : prices.data.length === 0 ? (
        <EmptyState title="No prices yet">
          Calls show "no price" until their model has one.
        </EmptyState>
      ) : (
        <Card>
          <Table>
            <THead>
              <tr>
                <Th>Model</Th>
                <Th className="text-right">Input</Th>
                <Th className="text-right">Cached input</Th>
                <Th className="text-right">Cache write</Th>
                <Th className="text-right">Output</Th>
                <Th className="text-right">Context window</Th>
                <Th className="text-right">From</Th>
              </tr>
            </THead>
            <TBody>
              {prices.data.map((price) => (
                <Tr key={`${price.model}@${price.effectiveFrom}`}>
                  <Td className="font-mono">{price.model}</Td>
                  <Td className="text-right font-mono">{dollars(price.inputPerMillion)}</Td>
                  <Td className="text-right font-mono">{dollars(price.cachedInputPerMillion)}</Td>
                  <Td className="text-right font-mono">{dollars(price.cacheWritePerMillion)}</Td>
                  <Td className="text-right font-mono">{dollars(price.outputPerMillion)}</Td>
                  <Td className="text-right font-mono text-muted">
                    {price.contextWindow ? price.contextWindow.toLocaleString("en-US") : "–"}
                  </Td>
                  <Td className="text-right font-mono text-muted">{price.effectiveFrom}</Td>
                </Tr>
              ))}
            </TBody>
          </Table>
        </Card>
      )}
    </div>
  );
}
