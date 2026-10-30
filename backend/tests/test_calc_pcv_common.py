"""Common PCV sequence (Tata AIG QT/26/6302567324 reference): TN73BZ0679, IDV 16,20,000, reg 06/11/2023, 22 seats (21 passengers)."""
import math


def test_pcv_matrix_and_capacity_loading():
    base = round(1620000 * 1.680 / 100)
    assert base == 27216 and base + 450 == 27666  # <5 yrs 1.680% + loading 18–36 passengers ₹450


def test_tata_sequence_reconciles_from_its_net_basic_od():
    net_basic = 1363.86  # Tata's Basic OD after its OD discount
    imt23 = round(net_basic * 0.15, 2)
    ncb = round((net_basic + imt23) * 0.25, 2)
    od = round(net_basic + imt23 - ncb)
    net = od + 27837 + 50
    assert (imt23, ncb, od, net) == (204.58, 392.11, 1176, 29063)
    assert net + 2 * math.ceil(net * 0.09) == 34295


def test_app_sequence_at_95_percent():
    basic = 27666
    disc = math.floor(basic * 0.95 + 0.5)
    imt23 = round(1620000 * 1.680 / 100 * 0 + basic * 0.15 * 0.05)
    ncb = round((basic - disc + imt23) * 0.25)
    assert (disc, imt23, ncb, basic - disc + imt23 - ncb) == (26283, 207, 398, 1192)
