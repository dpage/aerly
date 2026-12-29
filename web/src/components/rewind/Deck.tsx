import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { Link } from 'react-router-dom';
import { Box, Button, ButtonBase, IconButton, Stack } from '@mui/material';
import ChevronLeftIcon from '@mui/icons-material/ChevronLeft';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import CloseIcon from '@mui/icons-material/Close';
import IosShareIcon from '@mui/icons-material/IosShare';

import type { CardKind, Rewind } from '../../lib/travel/rewind';
import type { CountryShape } from '../../lib/travel/world-map';
import { shareImage, svgToPng } from '../../lib/share-image';
import { errorMessage } from '../../state/helpers';
import { useStore } from '../../state/store';
import CardArt, { CARD_HEIGHT, CARD_WIDTH } from './CardArt';
import { CARD_NAMES, cardText } from './text';
import { visuallyHidden } from './visually-hidden';

/** How many times its drawn size a shared card is: 1080 by 1920 pixels. */
const IMAGE_SCALE = 3;
/** How far a drag must go, in pixels, to change card. */
const SWIPE = 50;

interface Props {
  rewind: Rewind;
  cards: CardKind[];
  /** The country outlines: undefined while loading, null if they failed. */
  shapes: CountryShape[] | null | undefined;
  onClose: () => void;
}

/** The Rewind cards one at a time, moved between by swiping, the arrow keys or
 * the buttons, with a Share button for the one showing. */
export default function Deck({ rewind, cards, shapes, onClose }: Props) {
  const setNotice = useStore((s) => s.setNotice);
  const setError = useStore((s) => s.setError);
  const [index, setIndex] = useState(0);
  // Which way the last move went, for the slide; 0 before the first.
  const [direction, setDirection] = useState(0);
  const [drag, setDrag] = useState(0);
  const [sharing, setSharing] = useState(false);
  const dragFrom = useRef<number | null>(null);
  const svg = useRef<SVGSVGElement>(null);

  const last = cards.length - 1;
  const kind = cards[index];
  const text = cardText(kind, rewind);
  const waiting = sharing || (kind === 'map' && shapes === undefined);

  const go = (to: number) => {
    const next = Math.max(0, Math.min(last, to));
    if (next === index) return;
    setDirection(Math.sign(next - index));
    setIndex(next);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Alt+Left and the like belong to the browser.
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.key === 'ArrowLeft') go(index - 1);
      else if (e.key === 'ArrowRight') go(index + 1);
      else if (e.key === 'Home') go(0);
      else if (e.key === 'End') go(last);
      else if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });

  const onPointerDown = (e: PointerEvent) => {
    if (e.isPrimary && e.button === 0) dragFrom.current = e.clientX;
  };
  const onPointerMove = (e: PointerEvent) => {
    if (e.isPrimary && dragFrom.current !== null) setDrag(e.clientX - dragFrom.current);
  };
  const endDrag = (e: PointerEvent) => {
    if (!e.isPrimary || dragFrom.current === null) return;
    const moved = e.clientX - dragFrom.current;
    dragFrom.current = null;
    setDrag(0);
    if (e.type === 'pointerup' && Math.abs(moved) >= SWIPE) go(index - Math.sign(moved));
  };

  const share = async () => {
    if (waiting || !svg.current) return;
    setSharing(true);
    try {
      const png = await svgToPng(svg.current, CARD_WIDTH * IMAGE_SCALE, CARD_HEIGHT * IMAGE_SCALE);
      const slug = CARD_NAMES[kind].toLowerCase().replace(/ /g, '-');
      const file = new File([png], `aerly-rewind-${rewind.year}-${slug}.png`, {
        type: 'image/png',
      });
      if ((await shareImage(file, `Aerly Rewind ${rewind.year}`)) === 'downloaded') {
        setNotice({ message: 'Image saved to your downloads.', severity: 'success' });
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSharing(false);
    }
  };

  return (
    <>
      <Stack direction="row" justifyContent="space-between" sx={{ p: 1 }}>
        <IconButton color="inherit" aria-label="Close" onClick={onClose}>
          <CloseIcon />
        </IconButton>
        {/* aria-disabled rather than disabled, which would drop the focus. */}
        <Button
          color="inherit"
          startIcon={<IosShareIcon />}
          aria-disabled={waiting}
          onClick={() => void share()}
          sx={{ opacity: waiting ? 0.6 : 1 }}
        >
          {sharing ? 'Preparing…' : 'Share'}
        </Button>
      </Stack>
      <Box
        component="section"
        aria-roledescription="carousel"
        aria-label="Cards"
        sx={{ flex: 1, minHeight: 440, display: 'flex', flexDirection: 'column' }}
      >
        <Box
          aria-live="polite"
          data-testid="rewind-swipe"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onPointerLeave={endDrag}
          sx={{
            flex: 1,
            minHeight: 0,
            px: 1,
            display: 'grid',
            placeItems: 'center',
            containerType: 'size',
            overflow: 'hidden',
            userSelect: 'none',
            // Sideways drags are ours; scrolling and pinching stay the browser's.
            touchAction: 'pan-y pinch-zoom',
          }}
        >
          <Box
            key={kind}
            role="group"
            aria-roledescription="slide"
            aria-label={`${CARD_NAMES[kind]}, card ${index + 1} of ${cards.length}`}
            style={{ transform: drag === 0 ? undefined : `translateX(${drag}px)` }}
            sx={{
              // Text positioned out of sight stays inside the card.
              position: 'relative',
              width: `min(100cqw, 100cqh * ${CARD_WIDTH / CARD_HEIGHT})`,
              aspectRatio: `${CARD_WIDTH} / ${CARD_HEIGHT}`,
              borderRadius: 4,
              overflow: 'hidden',
              '@keyframes rewind-slide': {
                from: { transform: `translateX(${direction * 40}%)`, opacity: 0 },
              },
              '@media (prefers-reduced-motion: no-preference)': {
                animation: direction === 0 ? 'none' : 'rewind-slide 250ms ease-out',
              },
              '& > svg': { display: 'block' },
            }}
          >
            <CardArt ref={svg} kind={kind} rewind={rewind} shapes={shapes ?? null} />
            <div style={visuallyHidden}>
              <h2>{text.title}</h2>
              {text.lines.map((l) => (
                <p key={l}>{l}</p>
              ))}
              {text.remark && <p>{text.remark}</p>}
            </div>
          </Box>
        </Box>
        <Box sx={{ height: 40, display: 'grid', placeItems: 'center' }}>
          {kind === 'summary' && (
            <Button
              color="inherit"
              size="small"
              component={Link}
              to={`/history?year=${rewind.year}`}
            >
              See {rewind.year} in full
            </Button>
          )}
        </Box>
        <Stack
          direction="row"
          alignItems="center"
          justifyContent="center"
          sx={{ pb: 'max(8px, env(safe-area-inset-bottom))' }}
        >
          <IconButton
            color="inherit"
            aria-label="Previous card"
            aria-disabled={index === 0}
            onClick={() => go(index - 1)}
            sx={{ opacity: index === 0 ? 0.35 : 1 }}
          >
            <ChevronLeftIcon />
          </IconButton>
          {cards.map((c, i) => (
            <ButtonBase
              key={c}
              aria-label={CARD_NAMES[c]}
              aria-current={i === index}
              onClick={() => go(i)}
              sx={{
                width: 24,
                height: 24,
                borderRadius: '50%',
                '&.Mui-focusVisible': { outline: '2px solid currentColor' },
              }}
            >
              <Box
                sx={{
                  width: i === index ? 12 : 8,
                  height: i === index ? 12 : 8,
                  borderRadius: '50%',
                  bgcolor: 'currentColor',
                  opacity: i === index ? 1 : 0.55,
                }}
              />
            </ButtonBase>
          ))}
          <IconButton
            color="inherit"
            aria-label="Next card"
            aria-disabled={index === last}
            onClick={() => go(index + 1)}
            sx={{ opacity: index === last ? 0.35 : 1 }}
          >
            <ChevronRightIcon />
          </IconButton>
        </Stack>
      </Box>
    </>
  );
}
