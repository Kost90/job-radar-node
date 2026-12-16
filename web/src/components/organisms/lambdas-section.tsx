import type { ReactNode } from "react";
import { LambdaCard } from "@/components/molecules/lambda-card";
import type { LambdaCard as LambdaCardModel } from "@/lib/lambdas";

type Props = {
  cards: LambdaCardModel[];
  /**
   * more cards for the same grid, after the Lambda ones: the AI usage card (DESIGN.md 6.2), which spans the whole row
   * on a tablet (`sm:col-span-full lg:col-span-1`)
   */
  children?: ReactNode;
};

/**
 * The Lambda card row (DESIGN.md 1.4, 6.2): one column on a phone, two on a tablet (the AI usage card below them, full
 * width), three from lg, so the two Lambda cards and the AI usage card share one row. Not the design's `auto-fit,
 * minmax(320px, 1fr)`: three such columns need 988px of content, so from 1024px to ~1070px it made two and left the AI
 * card alone at half width on a second row.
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
