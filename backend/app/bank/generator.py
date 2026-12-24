"""Synthetic data generator for the fictional bank.

Generates customers and realistic card/account activity with labeled fraud. The same
generator feeds two places: the demo database (90 days of activity) and the fraud model's
training/test sets (a larger, independently seeded population), so the model is never
evaluated on the customers it was trained on.

Fraud patterns are injected on purpose so they overlap with legitimate behavior
(customers do travel abroad, buy laptops at night, and switch phones), which keeps the
classification problem honest instead of trivially separable.
"""

from __future__ import annotations

import math
import random
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

FIRST = ("Avery Blake Casey Dana Elliot Finley Gray Harper Indra Jordan Kai Logan Morgan Noor "
         "Oakley Parker Quinn Reese Sage Taylor Uma Vale Wren Yuki Zion Amara Bodhi Cyrus Delia "
         "Emeka Farah Gideon Hana Ilse Jonah Keira Luca Mila Niko Odette Priya Rafael Selin Tomas "
         "Usha Viktor Willa Xander Yara Zara").split()
LAST = ("Abernathy Bellweather Calloway Draycott Ellsworth Fairbanks Greenleaf Hollis Ingram "
        "Jessup Kettering Lindqvist Marchetti Northcott Okafor Pemberton Quintero Rasmussen "
        "Sorensen Thackeray Underhill Valcourt Whitlock Yarborough Zielinski Achebe Brannigan "
        "Castellano Delacroix Eriksen Fontaine Galloway Hargrove Iwasaki Jankowski Kowalczyk "
        "Lombardi Moreau Nakamura Oyelaran Petrakis Rinaldi Szabo Tanaka Varga Wexler").split()
STREETS = "Harbor Cedar Juniper Alder Lakeview Summit Orchard Bayside Ridgeway Willow Granite Meadow".split()
CITIES = [("Harborview", "CA"), ("Pine Hollow", "OR"), ("Silverton", "CO"), ("Marston", "TX"),
          ("Eastbrook", "NY"), ("Lakemont", "IL"), ("Redcliff", "AZ"), ("Brookfield", "WA"),
          ("Fairhaven", "MA"), ("Cypress Bay", "FL")]
EMPLOYERS = ["Northwind Logistics", "Bluepeak Health", "Orion Civic Works", "Cobalt Robotics",
             "Meridian Schools", "Tidewater Energy", "Harborview Medical", "Summit Retail Group",
             "Self-employed", "Alder & Finch LLP", "Quarry Software", "Evergreen Foods"]

# category -> (merchants, typical amount, risk prior used only by the generator)
CATEGORIES: dict[str, tuple[list[str], float, float]] = {
    "groceries": (["FreshCart Market", "Greenleaf Grocers", "Daily Basket"], 62, 0.02),
    "dining": (["Copper Pot Bistro", "Noodle Republic", "Bean & Ember Cafe", "Harbor Grill"], 34, 0.02),
    "fuel": (["Velo Fuel", "Northstar Gas"], 48, 0.03),
    "transport": (["CityRide", "MetroPass"], 21, 0.02),
    "utilities": (["Cascade Power & Light", "Bayline Water", "Fiberlink Internet"], 110, 0.01),
    "shopping": (["Marlow Department Store", "Threadline Apparel", "Homeway Goods"], 85, 0.05),
    "electronics": (["VoltBox Electronics", "Pixel Depot", "CircuitHub Online"], 420, 0.30),
    "travel": (["SkyBridge Airlines", "Waypoint Hotels", "Roam Rentals"], 380, 0.12),
    "entertainment": (["StreamVerse", "Cineplex Nine", "Arcadia Tickets"], 28, 0.03),
    "health": (["Wellpath Pharmacy", "ClearView Optometry"], 55, 0.02),
    "gift_cards": (["GiftHub Online", "CardVault Digital"], 150, 0.55),
    "crypto": (["CoinSpring Exchange", "BlockHarbor"], 600, 0.50),
    "cash": (["ATM Withdrawal"], 120, 0.10),
}
LEGIT_WEIGHTS = {"groceries": 18, "dining": 16, "fuel": 8, "transport": 7, "utilities": 3, "shopping": 10,
                 "electronics": 2, "travel": 2, "entertainment": 7, "health": 4, "gift_cards": 0.6,
                 "crypto": 0.4, "cash": 4}
FRAUD_WEIGHTS = {"electronics": 30, "gift_cards": 25, "crypto": 15, "travel": 8, "shopping": 12,
                 "cash": 6, "dining": 2, "entertainment": 2}
FOREIGN = ["GB", "MX", "CA", "FR", "DE", "BR", "NG", "RO", "VN", "PH"]


@dataclass
class CustomerProfile:
    id: str
    name: str
    email: str
    phone: str
    dob: str
    ssn: str
    address: str
    state: str
    credit_score: int
    annual_income: float
    monthly_debt: float
    employment_months: int
    employer: str
    customer_since: str
    spend_scale: float  # 1 is an average spender for the income
    active_hours: tuple[int, int]
    traveler: bool
    txn_per_day: float
    nsf_prone: bool = False
    pep: bool = False


@dataclass
class Txn:
    id: str
    customer_id: str
    account_kind: str
    ts: datetime
    amount: float
    direction: str
    merchant: str
    category: str
    channel: str
    country: str
    new_device: bool
    is_fraud: bool
    nsf: bool = False
    features: dict = field(default_factory=dict)


def _ssn(rng: random.Random) -> str:
    return f"{rng.randint(100, 899):03d}-{rng.randint(10, 99):02d}-{rng.randint(1000, 9999):04d}"


def make_customers(n: int, seed: int, id_offset: int = 1001) -> list[CustomerProfile]:
    rng = random.Random(seed)
    customers = []
    for i in range(n):
        first, last = rng.choice(FIRST), rng.choice(LAST)
        city, state = rng.choice(CITIES)
        income = round(rng.lognormvariate(math.log(72_000), 0.45), -2)
        score = int(min(850, max(560, rng.gauss(712, 55))))
        since = datetime(2026, 11, 1) - timedelta(days=rng.randint(60, 2400))
        customers.append(
            CustomerProfile(
                id=f"C-{id_offset + i}",
                name=f"{first} {last}",
                email=f"{first.lower()}.{last.lower()}{rng.randint(1, 99)}@example.com",
                phone=f"({rng.randint(201, 989)}) 555-{rng.randint(1000, 9999)}",
                dob=f"{rng.randint(1955, 2003)}-{rng.randint(1, 12):02d}-{rng.randint(1, 28):02d}",
                ssn=_ssn(rng),
                address=f"{rng.randint(10, 9800)} {rng.choice(STREETS)} {rng.choice(['St', 'Ave', 'Rd', 'Ln'])}, {city}, {state}",
                state=state,
                credit_score=score,
                annual_income=income,
                monthly_debt=round(income / 12 * rng.uniform(0.05, 0.38), 2),
                employment_months=rng.choice([3, 5, 8, 14, 26, 40, 66, 90, 130]),
                employer=rng.choice(EMPLOYERS),
                customer_since=since.date().isoformat(),
                spend_scale=rng.lognormvariate(0, 0.45),
                active_hours=rng.choice([(7, 22), (6, 21), (9, 24), (8, 23)]),
                traveler=rng.random() < 0.12,
                txn_per_day=rng.uniform(1.2, 3.4),
                nsf_prone=rng.random() < 0.06,
            )
        )
    return customers


def _monthly_card_spend(c: CustomerProfile) -> float:
    """What `generate_activity` would spend in an average month at scale 1."""
    lo, hi = c.active_hours
    awake = (hi - lo) / 24
    per_month = c.txn_per_day * 30 * (awake + (1 - awake) * 0.15)
    typical = sum(w * CATEGORIES[cat][1] for cat, w in LEGIT_WEIGHTS.items()) / sum(LEGIT_WEIGHTS.values())
    return per_month * typical * math.exp(0.55**2 / 2) * (1 + 0.012 * 7)  # lognormal mean, big-ticket purchases


def spending_scale(c: CustomerProfile) -> float:
    """People spend part of what is left after debt payments: thrifty ones a third, others over two thirds."""
    left = c.annual_income / 12 - c.monthly_debt
    share = min(0.7, max(0.3, 0.5 * c.spend_scale))
    return share * left / _monthly_card_spend(c)


def _amount(rng: random.Random, typical: float, scale: float) -> float:
    return round(max(1.5, rng.lognormvariate(math.log(typical * scale), 0.55)), 2)


def generate_activity(
    customers: list[CustomerProfile],
    days: int,
    seed: int,
    end: datetime | None = None,
    fraud_rate: float = 0.009,
) -> list[Txn]:
    """Card and account activity for every customer, sorted by time, with fraud labels."""
    rng = random.Random(seed)
    end = end or datetime(2026, 11, 4, 23, 0, tzinfo=timezone.utc)
    start = end - timedelta(days=days)
    out: list[Txn] = []
    counter = 0

    def tid() -> str:
        nonlocal counter
        counter += 1
        return f"T{seed % 100:02d}{counter:08d}"

    legit_cats, legit_w = zip(*LEGIT_WEIGHTS.items())
    fraud_cats, fraud_w = zip(*FRAUD_WEIGHTS.items())

    for c in customers:
        t = start
        scale = spending_scale(c)
        # Payroll credits twice a month.
        day = start
        while day < end:
            if day.day in (1, 15):
                out.append(Txn(tid(), c.id, "checking", day.replace(hour=9, minute=5), -round(c.annual_income / 24, 2),
                               "credit", c.employer + " Payroll", "income", "ach", "US", False, False))
            day += timedelta(days=1)
        while True:
            t += timedelta(hours=rng.expovariate(c.txn_per_day / 24))
            if t >= end:
                break
            lo, hi = c.active_hours
            if not (lo <= t.hour < hi) and rng.random() < 0.85:
                continue  # people mostly transact while awake
            cat = rng.choices(legit_cats, legit_w)[0]
            merchants, typical, _ = CATEGORIES[cat]
            channel = "atm" if cat == "cash" else rng.choices(["card_present", "online"], [0.68, 0.32])[0]
            if cat in ("utilities", "entertainment"):
                channel = "online"
            abroad = c.traveler and rng.random() < 0.08
            amount = _amount(rng, typical, scale)
            if rng.random() < 0.012:  # occasional legit big-ticket purchase, often online at night
                amount = round(amount * rng.uniform(4, 12), 2)
                if rng.random() < 0.3:
                    cat, channel = "electronics", "online"
                    t = t.replace(hour=rng.choice([22, 23, 0, 1]))
            out.append(Txn(tid(), c.id, "card" if channel != "atm" else "checking", t, amount, "debit",
                           rng.choice(merchants), cat, channel, rng.choice(FOREIGN) if abroad else "US",
                           rng.random() < (0.25 if abroad else 0.03), False,
                           nsf=c.nsf_prone and rng.random() < 0.03))

        # Fraud episodes: account takeover / card-not-present bursts.
        n_episodes = sum(1 for _ in range(int(days * c.txn_per_day)) if rng.random() < fraud_rate / 3)
        for _ in range(n_episodes):
            et = start + timedelta(seconds=rng.uniform(0, (end - start).total_seconds()))
            # ~35% of episodes are "quiet": domestic, known device, daytime, modest amounts.
            # They look like normal shopping and are the cases the model is expected to miss.
            quiet = rng.random() < 0.35
            if not quiet and rng.random() < 0.6:
                et = et.replace(hour=rng.choice([0, 1, 2, 3, 4, 5, 23]))
            country = rng.choice(FOREIGN) if (not quiet and rng.random() < 0.5) else "US"
            device = (not quiet) and rng.random() < 0.6
            for k in range(rng.choice([1, 1, 2, 3, 4])):
                cat = rng.choices(fraud_cats, fraud_w)[0]
                merchants, typical, _ = CATEGORIES[cat]
                amount = round(_amount(rng, typical, scale if quiet else 1.0)
                               * rng.uniform(0.8, 1.6 if quiet else 3.5), 2)
                channel = "atm" if cat == "cash" else rng.choices(["online", "card_present"], [0.8, 0.2])[0]
                out.append(Txn(tid(), c.id, "card", et + timedelta(minutes=k * rng.uniform(2, 25)), amount, "debit",
                               rng.choice(merchants), cat, channel, country, device, True))

    out.sort(key=lambda x: x.ts)
    return out


def add_structuring(customer: CustomerProfile, end: datetime, seed: int) -> list[Txn]:
    """Cash deposits just under the $10,000 reporting threshold: a classic AML red flag."""
    rng = random.Random(seed)
    txns = []
    for i in range(5):
        ts = end - timedelta(days=12 - i * 2, hours=rng.randint(1, 6))
        txns.append(Txn(f"TS{seed:03d}{i:05d}", customer.id, "checking", ts.replace(hour=rng.randint(10, 16)),
                        -round(rng.uniform(9_100, 9_950), 2), "credit", "Cash Deposit - Branch", "cash_deposit",
                        "cash", "US", False, False))
    return txns
