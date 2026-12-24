"""Devices, transfers and account links for the demo bank, with known answers.

Planted: a money-mule ring (six customers, one of whom is also the payee behind a vendor's
changed bank account), and three innocent look-alikes: a flat-share that collects rent, a family
on one laptop, and a branch tablet used by forty customers.
"""

from __future__ import annotations

import random
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.clock import DEMO_START as NOW
from app.models import Account, Customer, Device, DeviceLogin, Transfer, Vendor
from app.security.crypto import blind_index, decrypt

RING = [f"C-{n}" for n in range(1201, 1207)]
FLAT = [f"C-{n}" for n in range(1241, 1245)]
FAMILY = [f"C-{n}" for n in range(1231, 1234)]

# (days ago, hour, from, to, amount)
MOVES = [
    # Ring: one amount goes round and comes back a little smaller.
    (20, 10, "C-1201", "C-1206", 4_800.00), (19, 13, "C-1206", "C-1204", 4_560.00), (18, 9, "C-1204", "C-1201", 4_310.00),
    # Ring: four people pay in within two days, one amount leaves the next morning.
    (7, 11, "C-1202", "C-1201", 2_450.00), (7, 15, "C-1203", "C-1201", 2_900.00), (6, 9, "C-1204", "C-1201", 2_650.00),
    (6, 16, "C-1205", "C-1201", 2_780.00), (5, 8, "C-1201", "C-1206", 9_950.00),
    # Flat-share: three people pay their part of the rent, the fourth sends it to the landlord.
    (5, 18, "C-1241", "C-1244", 940.00), (5, 19, "C-1242", "C-1244", 940.00), (4, 8, "C-1243", "C-1244", 940.00),
    (4, 12, "C-1244", "C-1310", 3_760.00),
    # Family.
    (12, 20, "C-1231", "C-1233", 350.00), (3, 20, "C-1231", "C-1233", 350.00),
]


def seed_networks(db: Session) -> None:
    for a in db.execute(select(Account).where(Account.number_token.is_(None))).scalars():
        a.number_token = blind_index(decrypt(a.number_encrypted))
    if db.execute(select(Device.id).limit(1)).first() or db.get(Customer, "C-1310") is None:
        db.commit()
        return
    rng = random.Random(31)
    devices = {
        "D-101": ("Pixel 9, Android 16", RING[:4]),
        "D-102": ("Windows PC, Firefox", RING[3:]),
        "D-103": ("iPad, Safari", FLAT),
        "D-104": ("MacBook, Safari", FAMILY),
        "D-120": ("Branch tablet, Harborview", [f"C-{n}" for n in rng.sample(range(1141, 1200), 40)]),
    }
    for device_id, (label, users) in devices.items():
        db.add(Device(id=device_id, label=label))
        db.flush()
        for c in users:
            first = NOW - timedelta(days=rng.randint(22, 80), hours=rng.randint(0, 12))
            db.add(DeviceLogin(device_id=device_id, customer_id=c, logins=rng.randint(2, 30), first_seen=first,
                               last_seen=NOW - timedelta(days=rng.randint(0, 6), hours=rng.randint(1, 12))))
    for group in (FLAT, FAMILY):
        address = db.get(Customer, group[0]).address
        for c in group:
            db.get(Customer, c).address = address
    for i, (days, hour, a, b, amount) in enumerate(MOVES, 1):
        db.add(Transfer(id=f"TR-{i:04d}", ts=(NOW - timedelta(days=days)).replace(hour=hour), amount=amount,
                        from_customer=a, to_customer=b, from_account=f"A-{a[2:]}-CH", to_account=f"A-{b[2:]}-CH"))
    # The account a vendor "changed" to belongs to the ring's collector.
    payee, vendor = db.get(Account, "A-1201-CH"), db.get(Vendor, "V-203")
    vendor.bank_token, vendor.bank_account_last4 = payee.number_token, payee.number_last4
    db.commit()
