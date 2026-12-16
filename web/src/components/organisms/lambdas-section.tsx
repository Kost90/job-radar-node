import type { ReactNode } from "react";
import { LambdaCard } from "@/components/molecules/lambda-card";
import type { LambdaCard as LambdaCardModel } from "@/lib/lambdas";

type Props = {
  cards: LambdaCardModel[];
  /**
   * more cards for the same grid, after the Lambda ones: the AI usage card goes here (DESIGN.md 6.2). On a tablet it
   * spans the whole row (`sm:col-span-full lg:col-span-1`)
   */
  children?: ReactNode;
};

/**
 * The Lambda card row (DESIGN.md 1.4, 6.2): one column on a phone, two on a tablet, `auto-fit, minmax(320px, 1fr)`
 * from lg, so the two cards fill the row now and make room for the AI usage card later.
 */
export function LambdasSection({ cards, children }: Props) {
  return (
    <section aria-labelledby="lambdas-heading">
      <h2 id="lambdas-heading" className="sr-only">
        Lambda functions
      </h2>
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(320px,1fr))]">
        {cards.map((card, i) => (
          <LambdaCard key={card.key} card={card} index={i} />
        ))}
        {children}
      </div>
    </section>
  );
}
