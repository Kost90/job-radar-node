import type { ReactNode } from "react";
import { LambdaCard } from "@/components/molecules/lambda-card";
import type { LambdaCard as LambdaCardModel } from "@/lib/lambdas";

type Props = {
  cards: LambdaCardModel[];
  children?: ReactNode;
};

/**
 * Explicit breakpoints instead of `auto-fit, minmax(320px, 1fr)`: that left the AI card alone at half width on a second
 * row from 1024px to ~1070px.
 */
export function LambdasSection({ cards, children }: Props) {
  return (
    <section aria-labelledby="lambdas-heading">
      <h2 id="lambdas-heading" className="sr-only">
        Lambda functions and AI usage
      </h2>
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
        {cards.map((card, i) => (
          <LambdaCard key={card.key} card={card} index={i} />
        ))}
        {children}
      </div>
    </section>
  );
}
