//! Labour-market diagnosis of published checkpoints:
//! `cargo run --release --example jobs -- <r0.bin.zst> [<r1…>]`.
use livingsim_core::catalog::{catalog, content};
use livingsim_core::roads::NONE;
use livingsim_core::snapshot::decode_region;
use livingsim_core::time::age_years;
use std::collections::BTreeMap;

fn main() {
    let c = content();
    let cat = catalog();
    for p in std::env::args().skip(1) {
        let r = decode_region(&std::fs::read(&p).unwrap()).unwrap();
        let t = r.tick;
        println!("== {} (day {}) pop {}", r.name(), t / 1440, r.population());
        let h = &r.systems.economy.history;
        println!(
            "unemployment ‰ (last 60 days, every 5): {:?}",
            h.iter()
                .step_by(5)
                .map(|s| s.unemployment_permille)
                .collect::<Vec<_>>()
        );
        println!(
            "firms open/closed: {}/{}",
            h.last().map(|s| s.firms_open).unwrap_or(0),
            h.last().map(|s| s.firms_closed).unwrap_or(0)
        );
        // Job seekers.
        let mut by_edu = [0u32; 4];
        let mut by_age = BTreeMap::new();
        let mut long_term = 0;
        let mut seekers = vec![];
        for a in 0..r.agents.len() as u32 {
            let i = a as usize;
            if !r.resident(a) || r.agents.schedule[i] != cat.schedule_unemployed {
                continue;
            }
            seekers.push(a);
            let e = r.systems.demography.education_of(a).min(3) as usize;
            by_edu[e] += 1;
            *by_age
                .entry(age_years(r.agents.birth[i], t) / 10 * 10)
                .or_insert(0) += 1;
            if r.systems
                .demography
                .unemployed_since
                .get(&a)
                .is_some_and(|s| *s + 60 * 1440 <= t)
            {
                long_term += 1;
            }
        }
        println!(
            "job seekers {} (by education none/primary/secondary/university {:?}), >60 days {}",
            seekers.len(),
            by_edu,
            long_term
        );
        println!("  by age decade {:?}", by_age);
        // Vacancies.
        let mut staff = vec![0u32; r.systems.economy.firms.len()];
        let mut staff_prof: BTreeMap<(usize, u16), u32> = BTreeMap::new();
        for a in 0..r.agents.len() as u32 {
            let i = a as usize;
            let w = r.agents.work[i];
            if w == NONE || r.agents.profession[i] == u16::MAX || !r.agents.alive(a) {
                continue;
            }
            if let Some(f) = r.firm_at(w) {
                staff[f as usize] += 1;
                *staff_prof
                    .entry((f as usize, r.agents.profession[i]))
                    .or_insert(0) += 1;
            }
        }
        let mut vac_by_prof: BTreeMap<String, (u32, u8)> = BTreeMap::new();
        let mut blocked: BTreeMap<&str, u32> = BTreeMap::new();
        let mut by_kind: BTreeMap<String, (u32, u32, u32)> = BTreeMap::new();
        for (f, fm) in r.systems.economy.firms.iter().enumerate() {
            let def = &c.buildings[r.buildings.def[fm.building as usize] as usize];
            let k = by_kind.entry(format!("{:?}", fm.kind)).or_insert((0, 0, 0));
            k.0 += fm.positions as u32;
            k.1 += staff[f];
            if !fm.open {
                k.2 += fm.positions as u32;
                *blocked.entry("closed").or_insert(0) += fm.positions as u32;
                continue;
            }
            for js in &def.jobs {
                let have = staff_prof.get(&(f, js.profession)).copied().unwrap_or(0);
                let open = (js.count as u32).saturating_sub(have);
                if open == 0 {
                    continue;
                }
                let prof = &c.professions[js.profession as usize];
                let e = vac_by_prof
                    .entry(prof.id.clone())
                    .or_insert((0, prof.education));
                e.0 += open;
                let reason = if fm.is_private() && fm.cash <= 0 {
                    "in debt"
                } else if fm.is_private() && fm.profit_avg < 0 {
                    "losing money (hires to demand only)"
                } else if !fm.is_private() {
                    "public (no money limit)"
                } else {
                    "profitable"
                };
                *blocked.entry(reason).or_insert(0) += open;
            }
        }
        // Why vacancies of open firms are not filled.
        let mut gate: BTreeMap<&str, (u32, u32)> = BTreeMap::new();
        for (f, fm) in r.systems.economy.firms.iter().enumerate() {
            if !fm.open {
                continue;
            }
            let def = &c.buildings[r.buildings.def[fm.building as usize] as usize];
            let payroll: i64 = def
                .jobs
                .iter()
                .map(|j| {
                    staff_prof.get(&(f, j.profession)).copied().unwrap_or(0) as i64
                        * c.professions[j.profession as usize].wage_per_shift_cents
                })
                .sum();
            let vac = (fm.positions as u32).saturating_sub(staff[f]);
            if vac == 0 {
                continue;
            }
            let desired = r.desired_staff(f as u32);
            let g = if fm.is_private() && fm.cash <= payroll * 7 {
                "cash < 7 days of payroll"
            } else if fm.is_private() && fm.profit_avg < 0 && staff[f] >= desired {
                "losing money, at desired staff"
            } else {
                "can hire"
            };
            let e = gate.entry(g).or_insert((0, 0));
            e.0 += 1;
            e.1 += vac;
        }
        let mut fin: BTreeMap<String, (u32, u32, i64, i64, i64, u32)> = BTreeMap::new();
        for fm in r
            .systems
            .economy
            .firms
            .iter()
            .filter(|f| f.open && f.is_private())
        {
            let e = fin
                .entry(format!("{:?}", fm.kind))
                .or_insert((0, 0, 0, 0, 0, 0));
            e.0 += 1;
            if fm.cash < 0 {
                e.1 += 1;
            }
            e.2 += fm.cash / 100;
            e.3 += fm.revenue_yesterday / 100;
            e.4 += fm.costs_yesterday / 100;
            e.5 += fm.customers_yesterday;
        }
        for (k, v) in &fin {
            println!(
                "  {k:12} firms {:3} in debt {:3} | avg cash ${:7} | yesterday avg in ${:6} out ${:6} | customers {}",
                v.0, v.1, v.2 / v.0 as i64, v.3 / v.0 as i64, v.4 / v.0 as i64, v.5
            );
        }
        println!(
            "savings $ (every 10 days): {:?}",
            h.iter()
                .step_by(10)
                .map(|s| s.avg_savings / 100)
                .collect::<Vec<_>>()
        );
        println!(
            "output $k (every 10 days): {:?}",
            h.iter()
                .step_by(10)
                .map(|s| s.output / 100_000)
                .collect::<Vec<_>>()
        );
        let e = &r.systems.economy;
        println!(
            "accounts: treasury ${}k, rest of world ${}k, other regions ${}k; yesterday exports ${}k imports ${}k retail ${}k services ${}k rent ${}k",
            e.treasury / 100_000, e.world / 100_000, e.other_regions / 100_000,
            e.yesterday.exports / 100_000, e.yesterday.imports / 100_000,
            e.yesterday.retail_sales / 100_000, e.yesterday.service_sales / 100_000, e.yesterday.rent_paid / 100_000
        );
        println!(
            "open firms with vacancies by hiring gate (firms, vacancies): {:?}",
            gate
        );
        println!("positions / staff / in closed firms by kind: {:?}", by_kind);
        println!("unfilled positions by firm situation: {:?}", blocked);
        println!(
            "unfilled by profession (count, education needed): {:?}",
            vac_by_prof
        );
        let e = &r.systems.economy;
        println!(
            "yesterday: hires {} layoffs {} bankruptcies {} reopenings {}; treasury ${}k tax {}‰",
            e.yesterday.hires,
            e.yesterday.layoffs,
            e.yesterday.bankruptcies,
            e.yesterday.reopenings,
            e.treasury / 100_000,
            e.income_tax_permille
        );
        println!(
            "records (convicted people) {}, inmates {}",
            r.systems.crime.records.len(),
            r.systems.justice.inmates.len()
        );
    }
}
