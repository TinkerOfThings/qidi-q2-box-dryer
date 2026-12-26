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

## 5. Make the Fluidd login count (optional)

QIDI's Moonraker trusts every device on the home network, so adding a user in Fluidd
protects nothing by itself. `login_lock.py` changes that: only the devices you list can
use the printer without logging in.

Before you start:

- Install the card from step 3. Older versions of it do not send the login.
- Add a user in Fluidd and check that you can log in with it.
- Give the printer and the devices you will list fixed addresses in your router.
- Make sure you can log in to the printer over SSH, so you can undo it.

Then, while the printer is idle:

    ssh -t mks@<printer> 'sudo cp /tmp/box-dryer/login_lock.py /root/'
    ssh -t mks@<printer> 'sudo python3 /root/login_lock.py on --trust <address> --trust <address>'
    ssh -t mks@<printer> 'sudo python3 /root/login_lock.py status'
    ssh -t mks@<printer> 'sudo python3 /root/login_lock.py off'     # undo

- **List the computer that runs QIDI Studio.** Its Device page cannot log in.
- List the computer that runs printer-monitor, if you use it.
- Moonraker then answers only inside the printer. The service `qidi-login-lock` runs a
  small nginx (already on the printer) on port 7125, which passes on each visitor's real
  address. QIDI's own web server files are not changed.
- If that service stops, Fluidd still works at its normal address, but port 7125 does not.
- If the printer gets another address, run `on` again: its old address stays trusted until
  then, whichever device has it. `status` warns about this.
- Do not set `force_logins` in `moonraker.conf`: it also locks out the listed devices.
- A firmware update may replace `moonraker.conf`, which ends the lock. Check with `status`
  after an update and run `on` again. Undo with `off`, not by editing the file.
- **Not protected:** the camera pictures, SSH and any other service on the printer. Change
  the factory SSH passwords, or allow only SSH keys.
