# Installation

You need SSH access to the printer and its sudo password. Do not install while the
printer is printing or drying.

## 1. Back up the printer (recommended)

    export PRINTER=<printer address>
    read -rs PRINTER_PW && export PRINTER_PW
    tools/backup_printer.sh

Needs `sshpass`. The backup holds everything on the printer, including Wi-Fi details, so
keep it private.

## 2. Set the keep-dry address (optional)

Keep-dry needs [printer-monitor](https://github.com/TinkerOfThings/printer-monitor) on
another computer. Put its address in `QD_KEEP_API` at the top of
`installer/fluidd/qidi_box_dryer.js`. Without it, keep-dry shows as offline and everything
else works.

## 3. Install

    scp -r installer/fluidd mks@<printer>:/tmp/box-dryer
    ssh -t mks@<printer> 'sudo bash /tmp/box-dryer/apply_fluidd_integration.sh'

The script saves the factory files, checks that both patches fit, and puts the factory
files back if something fails. It is safe to run again.

Open Fluidd and look at the "Control Box" card. If you still see the old card, close all
Fluidd tabs and open it again, or clear the site data for the printer's address.

## 4. Undo

    ssh -t mks@<printer> 'sudo bash /tmp/box-dryer/restore_fluidd_integration.sh'

`/tmp` is emptied when the printer restarts; copy the folder again if it is gone.

A firmware update can overwrite Fluidd. Run step 3 again, and check the card before you
trust it.
