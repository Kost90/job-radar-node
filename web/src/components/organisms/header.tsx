import { Radar, RotateCcw, Volume2, VolumeX } from "lucide-react";
import { RangeSwitch } from "@/components/molecules/range-switch";
import { Button } from "@/components/ui/button";
import type { useSound } from "@/hooks/use-sound";
import type { Range } from "@/lib/types";

type Props = {
  range: Range;
  onRangeChange: (range: Range) => void;
  muted: boolean;
  onToggleMute: () => void;
  onReplay: () => void;
  soundProps: ReturnType<typeof useSound>["soundProps"];
};

export function Header({ range, onRangeChange, muted, onToggleMute, onReplay, soundProps }: Props) {
  const clickSound = soundProps("click");
  const replaySound = soundProps("replay");

  return (
    <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-4">
      <div className="flex items-center gap-3">
        <div className="grid size-9 place-items-center rounded-seg bg-primary text-primary-foreground shadow-logo">
          <Radar className="size-5" aria-hidden="true" />
        </div>
        <div>
          <h1 className="text-[22px] leading-tight font-[650] tracking-tight">Job Radar</h1>
          <p className="text-[13px] text-muted-foreground">Pipeline dashboard</p>
        </div>
      </div>

      <div className="flex w-full items-center gap-2 sm:w-auto">
        <RangeSwitch value={range} onChange={onRangeChange} itemProps={clickSound} className="flex-1 sm:flex-none" />
        <Button
          variant="outline"
          size="icon-lg"
          className="bg-card shadow-card hover:bg-accent max-sm:size-11"
          aria-label="Sound"
          aria-pressed={!muted}
          onPointerEnter={clickSound.onPointerEnter}
          onClick={() => {
            clickSound.onClick();
            onToggleMute();
          }}
        >
          {muted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
        </Button>
        <Button
          size="lg"
          className="h-9 rounded-lg px-4 shadow-primary hover:bg-primary-hover active:bg-primary-active max-sm:size-11 max-sm:px-0"
          aria-label="Replay animation"
          onPointerEnter={replaySound.onPointerEnter}
          onClick={() => {
            replaySound.onClick();
            onReplay();
          }}
        >
          <RotateCcw aria-hidden="true" />
          <span className="max-sm:hidden">Replay</span>
        </Button>
      </div>
    </header>
  );
}
