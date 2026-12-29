import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button, Menu, MenuItem } from '@mui/material';
import AutoAwesomeIcon from '@mui/icons-material/AutoAwesome';

/** The travel history page's way into Aerly Rewind: a button listing the years
 * there is one for. */
export default function RewindMenu({ years }: { years: number[] }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <Button
        size="small"
        variant="outlined"
        startIcon={<AutoAwesomeIcon />}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        onClick={(e) => setAnchor(e.currentTarget)}
      >
        Aerly Rewind
      </Button>
      <Menu anchorEl={anchor} open={anchor !== null} onClose={() => setAnchor(null)}>
        {years.map((y) => (
          <MenuItem key={y} component={Link} to={`/history/rewind/${y}`}>
            {y}
          </MenuItem>
        ))}
      </Menu>
    </>
  );
}
