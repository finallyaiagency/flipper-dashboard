(function () {
    const SCALE_MAX_STORAGE_KEY = "flip_tracker_scale_max";
    const data = window.FLIP_TRACKER_DATA || { headers: [], rows: [] };
    const headers = data.headers || [];
    const records = (data.rows || []).map((row, index) => {
        const sourceRow = Array.isArray(row) ? row : (Array.isArray(row.value) ? row.value : []);
        const values = {};
        headers.forEach((header, colIndex) => {
            values[header] = sourceRow[colIndex] == null ? "" : String(sourceRow[colIndex]).trim();
        });
        return {
            id: index,
            values,
            title: getAny(values, ["Title"]) || `Record ${index + 1}`,
            location: getAny(values, ["Location"]) || "Unknown",
            verdict: normalizeVerdict(getAny(values, ["Verdict"])),
            ask: parseMoney(getAny(values, ["Ask Price"])),
            openingOffer: parseMoney(getAny(values, ["Opening Offer"])),
            maxBuy: parseMoney(getAny(values, ["Max Buy Price"])),
            listPrice: parseMoney(getAny(values, ["List Price"])),
            acceptPrice: parseMoney(getAny(values, ["Accept Price"])),
            estimatedCosts: parseMoney(getAny(values, ["Estimated Costs", "Est. Costs"])),
            profit: parseMoney(getAny(values, ["Estimated Gross Profit", "Est. Gross Profit"])),
            roi: parsePercent(getAny(values, ["ROI", "ROI %"])),
            newEstimate: parseMoney(getAny(values, ["New Price Estimate", "New Retail Price", "MSRP", "List Price"])),
            days: parseFirstNumber(getAny(values, ["Sell Days Min", "Est. Days to Sell"])),
            confidence: getAny(values, ["Confidence"]) || "-",
            searchable: headers.map((header) => get(values, header)).join(" ").toLowerCase()
        };
    });

    const strongGoTopTwoIds = computeStrongGoTopTwoIds(records);

    const INVENTORY_SHEET = "Inventory Register";
    const INVENTORY_CACHE_KEY = "flip-tracker:inventory:v1";
    let inventoryRecords = [];
    let selectedInventoryId = null;
    let trackerMode = "opportunities";

    // Purchase evaluator: ledger matching + track record (2026-11-18).
    // True camera-vision identification is not possible in a static page
    // without an API key/backend, so identification is fuzzy matching
    // against the user's own Sales Ledger + Inventory Register.
    const SALES_SHEET = "Sales Ledger";
    const SALES_CACHE_KEY = "flip-tracker:sales-ledger:v1";
    const EBAY_TAX_RATE = 0.0725; // planning rate; tax on the full pre-coupon ask
    const PICKUP_PREMIUM_SMALL_WH = 20; // power stations under 1 kWh
    const PICKUP_PREMIUM_LARGE_WH = 60; // power stations 1 kWh and up
    const PICKUP_PREMIUM_WH_THRESHOLD = 1000;
    let salesRecords = [];
    let matchCorpus = []; // { name, category, soldUnits, inInventory }
    let currentTrackRecord = null; // { scope, units, avgPaid, avgSale, avgProfit, medianProfit, avgRoi, avgDays }
    let lastBestMatchKey = "";

    // Evaluator history (2026-12-25): last 20 saved evaluations in
    // localStorage, with a downscaled photo thumbnail, so a verdict can
    // be re-opened at the seller's location. Device-local only — nothing
    // is written to the Groundbnb sheet.
    const HISTORY_STORAGE_KEY = "flip-tracker:evaluator-history:v1";
    const HISTORY_MAX_ENTRIES = 20;
    const HISTORY_THUMB_MAX_PX = 320;
    let currentThumbnail = ""; // data URL for the attached/restored photo
    let currentFileName = "";


    const state = {
        filtered: [],
        selectedId: records[0] ? records[0].id : null
    };

    const els = {
        search: document.getElementById("search-input"),
        location: document.getElementById("location-filter"),
        verdict: document.getElementById("verdict-filter"),
        kpi: document.getElementById("kpi-filter"),
        sort: document.getElementById("sort-select"),
        scaleMax: document.getElementById("scale-max-select"),
        reset: document.getElementById("reset-filters"),
        list: document.getElementById("record-list"),
        railCount: document.getElementById("rail-count"),
        visibleCount: document.getElementById("visible-count"),
        totalCount: document.getElementById("total-count"),
        goRate: document.getElementById("go-rate"),
        avgRoi: document.getElementById("avg-roi"),
        position: document.getElementById("record-position"),
        title: document.getElementById("record-title"),
        prev: document.getElementById("prev-record"),
        next: document.getElementById("next-record"),
        roiGauge: document.getElementById("roi-gauge"),
        profitGauge: document.getElementById("profit-gauge"),
        buyGauge: document.getElementById("buy-gauge"),
        confidenceGauge: document.getElementById("confidence-gauge"),
        roiValue: document.getElementById("roi-value"),
        profitValue: document.getElementById("profit-value"),
        buyValue: document.getElementById("buy-value"),
        confidenceValue: document.getElementById("confidence-value"),
        quickVerdict: document.getElementById("quick-verdict"),
        quickAsk: document.getElementById("quick-ask"),
        quickLocation: document.getElementById("quick-location"),
        quickDays: document.getElementById("quick-days"),
        accordion: document.getElementById("accordion-zone"),
        panel: document.querySelector(".record-panel"),
        verdictIndicator: document.getElementById("verdict-indicator"),
        buyZone: document.getElementById("buy-zone"),
        cautionZone: document.getElementById("caution-zone"),
        sellZone: document.getElementById("sell-zone"),
        buyBand: document.getElementById("buy-band"),
        sellBand: document.getElementById("sell-band"),
        priceGuides: document.getElementById("price-guides"),
        priceMarkers: document.getElementById("price-markers"),
        priceLegend: document.getElementById("price-scale-legend"),
        cockpitFile: document.getElementById("cockpit-file-input"),
        cockpitFileLabel: document.getElementById("cockpit-file-label"),
        cockpitPreview: document.getElementById("cockpit-preview"),
        cockpitItemName: document.getElementById("cockpit-item-name"),
        cockpitMatchList: document.getElementById("cockpit-match-list"),
        cockpitMatchStatus: document.getElementById("cockpit-match-status"),
        cockpitCategory: document.getElementById("cockpit-category"),
        cockpitCapacity: document.getElementById("cockpit-capacity"),
        cockpitTrackRecord: document.getElementById("cockpit-track-record"),
        cockpitTrackScope: document.getElementById("cockpit-track-scope"),
        cockpitTrUnits: document.getElementById("cockpit-tr-units"),
        cockpitTrPaid: document.getElementById("cockpit-tr-paid"),
        cockpitTrSale: document.getElementById("cockpit-tr-sale"),
        cockpitTrProfit: document.getElementById("cockpit-tr-profit"),
        cockpitTrMedian: document.getElementById("cockpit-tr-median"),
        cockpitTrRoi: document.getElementById("cockpit-tr-roi"),
        cockpitTrDays: document.getElementById("cockpit-tr-days"),
        cockpitSellerAsk: document.getElementById("cockpit-seller-ask"),
        cockpitRetail: document.getElementById("cockpit-retail"),
        cockpitUsedLow: document.getElementById("cockpit-used-low"),
        cockpitUsedMedian: document.getElementById("cockpit-used-median"),
        cockpitUsedHigh: document.getElementById("cockpit-used-high"),
        cockpitCondition: document.getElementById("cockpit-condition"),
        cockpitStorage: document.getElementById("cockpit-storage"),
        cockpitRecommendation: document.getElementById("cockpit-recommendation"),
        cockpitMaxPay: document.getElementById("cockpit-max-pay"),
        cockpitBestAsk: document.getElementById("cockpit-best-ask"),
        cockpitAcceptFloor: document.getElementById("cockpit-accept-floor"),
        cockpitProfit: document.getElementById("cockpit-profit"),
        cockpitRoi: document.getElementById("cockpit-roi"),
        cockpitConfidence: document.getElementById("cockpit-confidence"),
        cockpitPersonalFit: document.getElementById("cockpit-personal-fit"),
        cockpitAllIn: document.getElementById("cockpit-all-in"),
        cockpitMaxBuyAvg: document.getElementById("cockpit-max-buy-avg"),
        cockpitVerdictLine: document.getElementById("cockpit-verdict-line"),
        cockpitRiskNotes: document.getElementById("cockpit-risk-notes"),
        useSelectedRecord: document.getElementById("use-selected-record"),
        copyCockpitPrompt: document.getElementById("copy-cockpit-prompt"),
        saveEvaluation: document.getElementById("save-cockpit-evaluation"),
        historyStatus: document.getElementById("cockpit-history-status"),
        historyList: document.getElementById("cockpit-history-list"),
        historyCount: document.getElementById("cockpit-history-count"),
        clearHistory: document.getElementById("clear-cockpit-history"),
        modeButtons: Array.from(document.querySelectorAll("[data-tracker-mode]")),
        inventoryView: document.getElementById("inventory-view"),
        inventoryGrid: document.getElementById("inventory-grid"),
        inventoryStatus: document.getElementById("inventory-source-status"),
        inventoryCount: document.getElementById("inventory-active-count"),
        inventoryCost: document.getElementById("inventory-cost-basis"),
        inventoryAsking: document.getElementById("inventory-asking-value"),
        inventoryDetail: document.getElementById("inventory-detail-panel"),
        inventoryDetailTitle: document.getElementById("inventory-detail-title"),
        inventoryDetailMeta: document.getElementById("inventory-detail-meta"),
        inventoryDetailNewLink: document.getElementById("inventory-detail-new-link"),
        inventoryRetailPrice: document.getElementById("inventory-retail-price"),
        inventoryRetailContext: document.getElementById("inventory-retail-context"),
        inventoryPriceMarkers: document.getElementById("inventory-price-markers"),
        inventoryPriceLegend: document.getElementById("inventory-price-legend")
    };

    function get(values, key) {
        return values[key] || "";
    }

    function getAny(values, keys) {
        for (const key of keys) {
            if (values[key]) return values[key];
        }
        return "";
    }

    function parseMoney(value) {
        const text = String(value || "").replace(/,/g, "");
        const match = text.match(/-?\d+(\.\d+)?/);
        return match ? Number(match[0]) : null;
    }

    function parsePercent(value) {
        const text = String(value || "").replace(/,/g, "");
        const match = text.match(/-?\d+(\.\d+)?/);
        if (!match) return null;
        const numeric = Number(match[0]);
        if (!text.includes("%") && Math.abs(numeric) <= 3) return numeric * 100;
        return numeric;
    }

    function parseFirstNumber(value) {
        const match = String(value || "").match(/\d+(\.\d+)?/);
        return match ? Number(match[0]) : null;
    }

    function normalizeVerdict(value) {
        const raw = String(value || "").trim();
        const lower = raw.toLowerCase();
        if (lower.includes("strong")) return "STRONG GO";
        if (lower.includes("no")) return "NO-GO";
        if (lower.includes("caution")) return "CAUTION";
        if (lower.includes("go")) return "GO";
        return raw || "-";
    }

    function money(value) {
        return value == null || Number.isNaN(value) ? "-" : `$${Math.round(value).toLocaleString()}`;
    }

    function pct(value) {
        return value == null || Number.isNaN(value) ? "-" : `${Math.round(value)}%`;
    }

    function safeText(value) {
        return value == null || value === "" ? "-" : String(value);
    }

    function setGauge(el, value, max, tone) {
        const numeric = value == null || Number.isNaN(value) ? 0 : Math.max(0, Math.min(100, (value / max) * 100));
        el.style.setProperty("--pct", `${numeric}%`);
        el.style.setProperty("--tone", tone);
    }

    function verdictClass(verdict) {
        const lower = String(verdict || "").toLowerCase();
        if (lower.includes("no")) return "no-go";
        if (lower.includes("caution")) return "caution";
        if (lower.includes("go")) return "go";
        return "";
    }

    function displayVerdict(record) {
        return isStrongGo(record) ? "STRONG GO" : normalizeVerdict(record?.verdict);
    }

    function buildFilters() {
        const locations = Array.from(new Set(records.map((record) => record.location).filter(Boolean))).sort((a, b) => a.localeCompare(b));
        const verdicts = Array.from(new Set(records.map((record) => record.verdict).filter(Boolean))).sort((a, b) => a.localeCompare(b));
        fillSelect(els.location, [["all", "All locations"], ...locations.map((value) => [value, value])]);
        fillSelect(els.verdict, [["all", "All verdicts"], ...verdicts.map((value) => [value, value])]);
    }

    function fillSelect(select, options) {
        select.innerHTML = options.map(([value, label]) => `<option value="${escapeAttr(value)}">${escapeHtml(label)}</option>`).join("");
    }

    function applyFilters() {
        const query = els.search.value.trim().toLowerCase();
        const location = els.location.value;
        const verdict = els.verdict.value;
        const kpi = els.kpi.value;

        state.filtered = records.filter((record) => {
            if (query && !record.searchable.includes(query)) return false;
            if (location !== "all" && record.location !== location) return false;
            if (verdict !== "all" && displayVerdict(record) !== verdict) return false;
            if (kpi === "go" && !["GO", "STRONG GO"].includes(displayVerdict(record))) return false;
            if (kpi === "roi60" && !(record.roi != null && record.roi >= 60)) return false;
            if (kpi === "profit50" && !(record.profit != null && record.profit >= 50)) return false;
            if (kpi === "ask100" && !(record.ask != null && record.ask <= 100)) return false;
            if (kpi === "caution" && ["GO", "STRONG GO"].includes(displayVerdict(record))) return false;
            return true;
        });

        state.filtered.sort(sorter(els.sort.value));
        if (!state.filtered.some((record) => record.id === state.selectedId)) {
            state.selectedId = state.filtered[0] ? state.filtered[0].id : null;
        }
        render();
    }

    function sorter(mode) {
        const byText = (field) => (a, b) => String(a[field] || "").localeCompare(String(b[field] || ""));
        const byNumDesc = (field) => (a, b) => (b[field] ?? -Infinity) - (a[field] ?? -Infinity);
        const byNumAsc = (field) => (a, b) => (a[field] ?? Infinity) - (b[field] ?? Infinity);
        const options = {
            "roi-desc": byNumDesc("roi"),
            "profit-desc": byNumDesc("profit"),
            "ask-asc": byNumAsc("ask"),
            "ask-desc": byNumDesc("ask"),
            "maxbuy-asc": byNumAsc("maxBuy"),
            "days-asc": byNumAsc("days"),
            "location-asc": byText("location"),
            "title-asc": byText("title")
        };
        return options[mode] || options["roi-desc"];
    }

    function render() {
        renderSummary();
        renderList();
        renderDetail();
    }

    function renderSummary() {
        const visible = state.filtered.length;
        const go = state.filtered.filter((record) => ["GO", "STRONG GO"].includes(displayVerdict(record))).length;
        const roiValues = state.filtered.map((record) => record.roi).filter((value) => value != null && !Number.isNaN(value));
        const avg = roiValues.length ? roiValues.reduce((sum, value) => sum + value, 0) / roiValues.length : 0;
        els.visibleCount.textContent = visible;
        els.totalCount.textContent = records.length;
        els.goRate.textContent = visible ? `${Math.round((go / visible) * 100)}%` : "0%";
        els.avgRoi.textContent = `${Math.round(avg)}%`;
        els.railCount.textContent = visible;
    }

    function renderList() {
        const preservedScrollTop = els.list.scrollTop;
        if (!state.filtered.length) {
            els.list.innerHTML = '<div class="empty-state">No records match these filters.</div>';
            els.list.scrollTop = 0;
            return;
        }
        els.list.innerHTML = state.filtered.map((record) => `
            <button class="record-item ${record.id === state.selectedId ? "active" : ""}" type="button" data-id="${record.id}">
                <strong>${escapeHtml(record.title)}</strong>
                <small>${escapeHtml(record.location)} | Ask ${escapeHtml(money(record.ask))} | ROI ${escapeHtml(pct(record.roi))}</small>
                <span class="tag-row">
                    <span class="tag ${verdictClass(displayVerdict(record))}">${escapeHtml(displayVerdict(record))}</span>
                    <span class="tag">${escapeHtml(money(record.profit))} profit</span>
                </span>
            </button>
        `).join("");
        els.list.scrollTop = preservedScrollTop;
    }

    function renderDetail() {
        const record = state.filtered.find((item) => item.id === state.selectedId);
        if (!record) {
            els.position.textContent = "0 / 0";
            els.title.textContent = "No records";
            els.accordion.innerHTML = '<div class="empty-state">Adjust filters to show records.</div>';
            els.panel.dataset.verdict = "";
            els.verdictIndicator.textContent = "Verdict: -";
            clearPriceScale();
            return;
        }

        const index = state.filtered.findIndex((item) => item.id === record.id);
        const values = record.values;
        els.position.textContent = `${index + 1} / ${state.filtered.length}`;
        els.title.textContent = record.title;
        els.roiValue.textContent = pct(record.roi);
        els.profitValue.textContent = money(record.profit);
        els.buyValue.textContent = money(record.maxBuy);
        els.confidenceValue.textContent = record.confidence;
        els.quickVerdict.textContent = record.verdict;
        els.quickAsk.textContent = money(record.ask);
        els.quickLocation.textContent = record.location;
        els.quickDays.textContent = safeText(sellDays(values));
        setVerdictVisual(record);

        setGauge(els.roiGauge, record.roi, 120, record.roi >= 60 ? "var(--hud)" : "var(--amber)");
        setGauge(els.profitGauge, record.profit, 400, record.profit >= 50 ? "var(--hud)" : "var(--amber)");
        setGauge(els.buyGauge, record.maxBuy, Math.max(100, record.ask || record.maxBuy || 100), "var(--cyan)");
        setGauge(els.confidenceGauge, confidenceScore(record.confidence), 100, confidenceTone(record.confidence));
        renderPriceScale(record);

        els.accordion.innerHTML = [
            section("Mission Brief", values, ["Scan Timestamp", "Date analyzed", "Status", "Listing ID", "Listing URL", "URL", "Title", "Ask Price", "Location", "Verdict", "Confidence", "Sell Days Min", "Sell Days Max", "Est. Days to Sell"], true),
            section("Pricing", values, ["Max Buy Price", "Opening Offer", "List Price", "Accept Price", "Estimated Costs", "Est. Costs", "Estimated Gross Profit", "Est. Gross Profit", "ROI", "ROI %", "Price Justification"], true),
            section("Item ID", values, ["Seller Name", "Category", "Brand", "Model", "Part Number / SKU", "Size / Dimensions", "Condition Stated", "Condition", "Condition From Photos", "Accessories Included", "Key Accessories"], false),
            section("Media And Quality Gate", values, ["Photos Available", "Photos Inspected", "Vision Quality", "Media Inspected", "Data Quality", "Browser URL Verified", "Expected Listing ID", "Actual Listing ID"], false),
            section("Risk And Sales Notes", values, ["Missing / Risk Items", "Missing/Risk Items", "Demand Trend", "Seasonality", "Competition Level", "Red Flags", "Green Flags", "Suggested Title Keywords"], false),
            section("Seller Messages", values, ["Soft Seller Message", "Soft Message", "Lowball Seller Message", "Lowball Message", "Recommended Message"], false),
            allColumns(values)
        ].join("");
    }

    function scoreForStrongGo(record) {
        if (!record) return -Infinity;
        const normalized = normalizeVerdict(record.verdict);
        if (normalized === "NO-GO" || normalized === "CAUTION") return -Infinity;
        const roi = record.roi == null || Number.isNaN(record.roi) ? -Infinity : record.roi;
        const profit = record.profit == null || Number.isNaN(record.profit) ? -Infinity : record.profit;
        if (!Number.isFinite(roi) || !Number.isFinite(profit)) return -Infinity;
        return roi + (profit / 2);
    }

    function computeStrongGoTopTwoIds(allRecords) {
        return new Set(
            allRecords
                .map((record) => ({ id: record.id, score: scoreForStrongGo(record) }))
                .filter((entry) => Number.isFinite(entry.score) && entry.score > 0)
                .sort((a, b) => b.score - a.score)
                .slice(0, 2)
                .map((entry) => entry.id)
        );
    }

    function isStrongGo(record) {
        if (!record) return false;
        if (normalizeVerdict(record.verdict) === "STRONG GO") return true;
        return strongGoTopTwoIds.has(record.id);
    }

    function setVerdictVisual(record) {
        const normalized = normalizeVerdict(record?.verdict);
        const verdictText = isStrongGo(record) ? "STRONG GO" : normalized;
        els.panel.dataset.verdict = verdictText;
        if (isStrongGo(record)) {
            els.panel.dataset.strongGo = "true";
        } else {
            delete els.panel.dataset.strongGo;
        }
        const tone = verdictClass(verdictText);
        els.verdictIndicator.className = "verdict-indicator";
        if (tone) els.verdictIndicator.classList.add(tone);
        if (isStrongGo(record)) els.verdictIndicator.classList.add("strong-go");
        els.verdictIndicator.textContent = `Verdict: ${verdictText}`;
    }

    function clearPriceScale() {
        els.buyZone.style.left = "0%";
        els.buyZone.style.width = "0%";
        els.cautionZone.style.left = "0%";
        els.cautionZone.style.width = "0%";
        els.sellZone.style.left = "0%";
        els.sellZone.style.width = "100%";
        els.buyBand.style.left = "0%";
        els.buyBand.style.width = "0%";
        els.sellBand.style.left = "0%";
        els.sellBand.style.width = "0%";
        els.priceGuides.innerHTML = "";
        els.priceMarkers.innerHTML = "";
        els.priceLegend.innerHTML = "";
    }

    function renderPriceScale(record) {
        const targetSale = [record.maxBuy, record.estimatedCosts, record.profit].every((value) => value != null)
            ? record.maxBuy + record.estimatedCosts + record.profit
            : null;
        const percentBase = valueOr(record.newEstimate, valueOr(record.listPrice, null));
        const points = [
            { label: "Opening", value: record.openingOffer, tone: "var(--buy-red)" },
            { label: "Max Buy", value: record.maxBuy, tone: "var(--buy-red)" },
            { label: "Ask", value: record.ask, tone: "var(--amber)" },
            { label: "Accept", value: record.acceptPrice, tone: "var(--sale-blue)" },
            { label: "List", value: record.listPrice, tone: "var(--sale-blue)" },
            { label: "New Est", value: record.newEstimate, tone: "var(--sale-blue)" },
            { label: "Costs", value: record.estimatedCosts, tone: "var(--steel)" },
            { label: "Profit Target", value: targetSale, tone: "var(--profit-green)" }
        ].filter((point) => point.value != null && !Number.isNaN(point.value));

        if (!points.length) {
            clearPriceScale();
            return;
        }

        const maxima = points.map((point) => point.value);
        const scaleMax = getScaleMax(maxima, percentBase);
        const buyEnd = clamp(0, valueOr(record.maxBuy, scaleMax * 0.35), scaleMax);
        const cautionEnd = clamp(buyEnd, valueOr(record.acceptPrice, scaleMax * 0.68), scaleMax);

        setSpan(els.buyZone, 0, buyEnd, scaleMax);
        setSpan(els.cautionZone, buyEnd, cautionEnd, scaleMax);
        setSpan(els.sellZone, cautionEnd, scaleMax, scaleMax);
        setSpan(els.buyBand, valueOr(record.openingOffer, buyEnd * 0.65), buyEnd, scaleMax);
        setSpan(els.sellBand, valueOr(record.acceptPrice, cautionEnd), valueOr(record.listPrice, scaleMax), scaleMax);
        renderGuides(scaleMax, valueOr(percentBase, scaleMax));

        els.priceMarkers.innerHTML = points.map((point, index) => {
            const position = pctPos(point.value, scaleMax);
            return `
                <div class="price-marker" style="--x:${position}%;--row:${index % 3};--tone:${point.tone}">
                    <span class="price-dot"></span>
                    <span class="price-chip">${escapeHtml(point.label)} ${escapeHtml(money(point.value))}</span>
                </div>
            `;
        }).join("");

        els.priceLegend.innerHTML = [
            `<span class="legend-item">Buy Zone: 0 to ${escapeHtml(money(buyEnd))}</span>`,
            `<span class="legend-item">Sell Zone: ${escapeHtml(money(cautionEnd))} to ${escapeHtml(money(scaleMax))}</span>`,
            `<span class="legend-item">Target Profit: ${escapeHtml(money(record.profit))}</span>`
        ].join("");
    }

    function renderGuides(scaleMax, percentBase) {
        const guidePercents = [25, 50, 60, 75, 90, 100];
        const base = Number.isFinite(percentBase) && percentBase > 0 ? percentBase : scaleMax;
        els.priceGuides.innerHTML = guidePercents.map((percent) => {
            const x = clamp(0, (base * (percent / 100)), scaleMax);
            const cls = percent === 100 ? "price-guide price-guide-100" : "price-guide";
            return `
                <div class="${cls}" style="--x:${pctPos(x, scaleMax)}%;" aria-hidden="true"></div>
            `;
        }).join("");
    }

    function getScaleMax(maxima, percentBase) {
        const selected = String(els.scaleMax.value || "1000");
        if (selected === "auto") return autoScaleMax(maxima, percentBase);
        const numeric = Number(selected);
        if (!Number.isFinite(numeric) || numeric <= 0) return 1000;
        return numeric;
    }

    function autoScaleMax(values, percentBase) {
        if (Number.isFinite(percentBase) && percentBase > 0) {
            return percentBase;
        }
        const peak = Math.max(1, ...(values || [1]));
        if (peak <= 100) return 100;
        if (peak <= 500) return 500;
        if (peak <= 1000) return 1000;
        if (peak <= 2000) return 2000;
        if (peak <= 5000) return 5000;
        return Math.ceil(peak / 1000) * 1000;
    }

    function setSpan(element, start, end, max) {
        const from = pctPos(clamp(0, start, max), max);
        const to = pctPos(clamp(0, end, max), max);
        const width = Math.max(0, to - from);
        element.style.left = `${from}%`;
        element.style.width = `${width}%`;
    }

    function pctPos(value, max) {
        if (max <= 0) return 0;
        return (value / max) * 100;
    }

    function valueOr(value, fallback) {
        return value == null || Number.isNaN(value) ? fallback : value;
    }

    function clamp(min, value, max) {
        return Math.min(max, Math.max(min, value));
    }

    function sellDays(values) {
        const min = getAny(values, ["Sell Days Min"]);
        const max = getAny(values, ["Sell Days Max"]);
        if (min && max) return `${min}-${max} days`;
        return getAny(values, ["Est. Days to Sell"]);
    }

    function section(title, values, keys, open) {
        const fields = keys.filter((key) => headers.includes(key)).map((key) => field(key, get(values, key))).join("");
        return `<details ${open ? "open" : ""}><summary>${escapeHtml(title)}</summary><div class="field-grid">${fields}</div></details>`;
    }

    function allColumns(values) {
        return `<details><summary>All Columns</summary><div class="field-grid">${headers.map((header) => field(header, get(values, header))).join("")}</div></details>`;
    }

    function field(label, value) {
        const text = safeText(value);
        const rendered = /^https?:\/\//i.test(text)
            ? `<a href="${escapeAttr(text)}" target="_blank" rel="noopener noreferrer">${escapeHtml(text)}</a>`
            : escapeHtml(text);
        return `<div class="field"><span class="field-label">${escapeHtml(label)}</span><div class="field-value">${rendered}</div></div>`;
    }

    function confidenceScore(value) {
        const lower = String(value || "").toLowerCase();
        if (lower.includes("high")) return 88;
        if (lower.includes("medium")) return 58;
        if (lower.includes("low")) return 28;
        return 42;
    }

    function confidenceTone(value) {
        const score = confidenceScore(value);
        if (score >= 80) return "var(--hud)";
        if (score >= 50) return "var(--amber)";
        return "var(--danger)";
    }

    function moveSelection(direction) {
        if (!state.filtered.length) return;
        const current = state.filtered.findIndex((record) => record.id === state.selectedId);
        const next = (current + direction + state.filtered.length) % state.filtered.length;
        state.selectedId = state.filtered[next].id;
        render();
    }

    function selectedRecord() {
        return state.filtered.find((item) => item.id === state.selectedId) || records.find((item) => item.id === state.selectedId) || null;
    }

    function numFromInput(element) {
        const numeric = Number(element?.value || 0);
        return Number.isFinite(numeric) ? numeric : 0;
    }

    function setInputValue(element, value) {
        if (!element || value == null || Number.isNaN(value)) return;
        element.value = String(Math.round(value));
    }

    function personalUseFit(category) {
        const lower = String(category || "").toLowerCase();
        if (/solar|power|battery|charger|generator|inverter|camp|emergency/.test(lower)) return "Possible personal use";
        if (/kayak|paddle|sup|board/.test(lower)) return "Resale only";
        if (/car|vehicle|cadillac|auto/.test(lower)) return "Unload / not a flip";
        return "Review";
    }

    function storagePenalty(storage) {
        const lower = String(storage || "").toLowerCase();
        if (lower.includes("very")) return 0.16;
        if (lower.includes("high")) return 0.1;
        if (lower.includes("medium")) return 0.05;
        return 0;
    }

    function analyzeCockpitCandidate() {
        if (!els.cockpitRecommendation) return;
        const sellerAsk = numFromInput(els.cockpitSellerAsk);
        const retail = numFromInput(els.cockpitRetail);
        const usedLow = numFromInput(els.cockpitUsedLow);
        const usedMedian = numFromInput(els.cockpitUsedMedian);
        const usedHigh = numFromInput(els.cockpitUsedHigh);
        const condition = Math.max(1, Math.min(10, numFromInput(els.cockpitCondition) || 7));
        const category = els.cockpitCategory.value;
        const storage = els.cockpitStorage.value;
        const compAnchor = usedMedian || usedHigh || usedLow || retail * 0.65 || sellerAsk;
        const conditionFactor = 0.82 + ((condition - 5) * 0.035);
        const burden = storagePenalty(storage);
        const bestAsk = Math.max(0, compAnchor * conditionFactor * (1 - burden));
        const acceptFloor = Math.max(0, Math.min(bestAsk * 0.82, usedLow || bestAsk * 0.82));
        const quickSale = Math.max(0, acceptFloor * 0.92);
        const targetCosts = Math.max(10, bestAsk * 0.08);
        const targetProfit = Math.max(35, bestAsk * 0.28);
        const maxPay = Math.max(0, acceptFloor - targetCosts - targetProfit);
        // All-in cost: eBay delivered = ask + 7.25% tax on the full ask;
        // local pickup = ask + tiered pickup premium for power stations.
        const source = cockpitSource();
        const capacityWh = numFromInput(els.cockpitCapacity);
        const allIn = allInCost(sellerAsk, source, category, els.cockpitItemName.value, capacityWh);
        const expectedProfit = acceptFloor - allIn.allIn - targetCosts;
        const roi = allIn.allIn > 0 ? (expectedProfit / allIn.allIn) * 100 : 0;
        // Verdict: expected profit vs the track-record average profit for
        // this item/category. A NO-GO always names the yes-price.
        let verdict;
        let maxBuyAvg = null;
        if (currentTrackRecord && currentTrackRecord.avgProfit != null) {
            const avgProfit = currentTrackRecord.avgProfit;
            if (expectedProfit >= avgProfit) verdict = "GO";
            else if (expectedProfit >= Math.max(20, avgProfit * 0.5)) verdict = "MARGINAL";
            else verdict = "NO-GO";
            const target = acceptFloor - targetCosts - avgProfit;
            maxBuyAvg = Math.max(0, source === "ebay" ? target / (1 + EBAY_TAX_RATE) : target - allIn.extra);
        } else {
            if (sellerAsk <= maxPay && roi >= 45) verdict = "GO";
            else if (sellerAsk <= maxPay * 1.12 && roi >= 25) verdict = "MARGINAL";
            else verdict = "NO-GO";
        }

        const confidence = [usedLow, usedMedian, usedHigh, retail].filter((value) => value > 0).length;
        const notes = [];
        notes.push(`All-in cost ${money(allIn.allIn)} (${money(sellerAsk)} ask ${allIn.extraLabel}).`);
        if (sellerAsk > maxPay) notes.push(`Seller ask is ${money(sellerAsk - maxPay)} above target max pay.`);
        if (allIn.premiumApplies && !allIn.premiumKnown) notes.push("Pickup premium unknown — enter capacity (Wh) for the $20 (<1 kWh) / $60 (1 kWh+) tier.");
        if (storagePenalty(storage) >= 0.1) notes.push("Bulky storage burden: require a bigger margin or faster sale.");
        if (retail && bestAsk > retail * 0.9) notes.push("Used asking estimate is close to new retail; verify comps before buying.");
        if (personalUseFit(category).includes("Unload")) notes.push("Treat as unload/personal asset, not flip-profit inventory.");
        notes.push(`Quick-sale target: ${money(quickSale)}.`);

        els.cockpitRecommendation.textContent = verdict;
        els.cockpitMaxPay.textContent = money(maxPay);
        els.cockpitBestAsk.textContent = money(bestAsk);
        els.cockpitAcceptFloor.textContent = money(acceptFloor);
        els.cockpitProfit.textContent = money(expectedProfit);
        if (els.cockpitAllIn) els.cockpitAllIn.textContent = money(allIn.allIn);
        if (els.cockpitMaxBuyAvg) els.cockpitMaxBuyAvg.textContent = maxBuyAvg == null ? "—" : money(maxBuyAvg);
        els.cockpitRoi.textContent = `ROI ${pct(roi)}`;
        els.cockpitConfidence.textContent = `Confidence ${confidence >= 3 ? "Medium/High" : "Low"}`;
        els.cockpitPersonalFit.textContent = `Personal fit ${personalUseFit(category)}`;
        els.cockpitRiskNotes.innerHTML = notes.map((note) => `<li>${escapeHtml(note)}</li>`).join("");
        if (els.cockpitVerdictLine) {
            if (currentTrackRecord && currentTrackRecord.avgProfit != null) {
                let yesPrice = "";
                if (verdict === "NO-GO") {
                    yesPrice = ` Yes at ${money(maxBuyAvg)} ask or less`;
                    if (allIn.premiumApplies && !allIn.premiumKnown) yesPrice += " before the pickup premium";
                    yesPrice += ".";
                }
                els.cockpitVerdictLine.textContent = `Expected profit ${money(expectedProfit)} vs your ${currentTrackRecord.scope} average profit ${money(currentTrackRecord.avgProfit)} — ${verdict}.${yesPrice}`;
            } else {
                els.cockpitVerdictLine.textContent = "No sales history for this item or category yet — verdict is from comps only.";
            }
            els.cockpitVerdictLine.hidden = false;
        }
    }

    function loadSelectedRecordIntoCockpit() {
        const record = selectedRecord();
        if (!record) return;
        els.cockpitItemName.value = record.title || "";
        setCategory(getAny(record.values, ["Category", "Type"]) || "Review");
        setInputValue(els.cockpitSellerAsk, record.ask);
        setInputValue(els.cockpitRetail, record.newEstimate || record.listPrice);
        setInputValue(els.cockpitUsedMedian, record.acceptPrice || record.listPrice || record.ask);
        setInputValue(els.cockpitUsedLow, record.maxBuy || record.openingOffer);
        setInputValue(els.cockpitUsedHigh, record.newEstimate || record.listPrice || record.ask);
        const condition = getAny(record.values, ["Condition Stated", "Condition", "Condition From Photos"]);
        els.cockpitCondition.value = /new/i.test(condition) ? "9" : /fair|parts|repair/i.test(condition) ? "5" : "7";
        updateTrackRecord();
        analyzeCockpitCandidate();
    }

    function cockpitPrompt() {
        return [
            "Evaluate this local flipping opportunity from the attached screenshot/photo/PDF.",
            `Item/OCR note: ${els.cockpitItemName.value}`,
            `Category: ${els.cockpitCategory.value}`,
            `Seller ask: $${els.cockpitSellerAsk.value}`,
            `New retail: $${els.cockpitRetail.value}`,
            `Used comps low/median/high: $${els.cockpitUsedLow.value} / $${els.cockpitUsedMedian.value} / $${els.cockpitUsedHigh.value}`,
            `Condition score: ${els.cockpitCondition.value}/10`,
            `Storage burden: ${els.cockpitStorage.value}`,
            "Return: item identification, risks/missing parts, local demand, suggested max pay, opening offer, best asking price, lowest acceptable sale price, quick-sale price, expected profit, ROI, confidence, and Buy/Pass/Maybe recommendation. Exclude personal/unload items from flip-profit metrics."
        ].join("\n");
    }

    function handleCockpitFile() {
        const file = els.cockpitFile.files && els.cockpitFile.files[0];
        if (!file) return;
        currentFileName = file.name;
        currentThumbnail = "";
        els.cockpitFileLabel.textContent = `${file.name} · ${(file.size / 1024).toFixed(0)} KB`;
        if (file.type.startsWith("image/")) {
            els.cockpitPreview.src = URL.createObjectURL(file);
            els.cockpitPreview.hidden = false;
            // Downscaled copy for evaluator history; full-size phone
            // photos would blow the localStorage quota in a few saves.
            void makeThumbnail(file).then((thumb) => { currentThumbnail = thumb; });
        } else {
            els.cockpitPreview.hidden = true;
            els.cockpitFileLabel.textContent += " · PDF ready for future extraction";
        }
        if (els.cockpitMatchStatus) {
            els.cockpitMatchStatus.textContent = "Photo attached — type the item name below to identify it against your Sales Ledger + Inventory Register.";
        }
    }

    // ---- Evaluator history: saved verdicts on this device ----

    async function makeThumbnail(file) {
        try {
            let bitmap = null;
            if (window.createImageBitmap) {
                try { bitmap = await createImageBitmap(file, { imageOrientation: "from-image" }); }
                catch (_e) { bitmap = await createImageBitmap(file); }
            }
            const source = bitmap || await new Promise((resolve, reject) => {
                const img = new Image();
                const url = URL.createObjectURL(file);
                img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
                img.onerror = (err) => { URL.revokeObjectURL(url); reject(err); };
                img.src = url;
            });
            const width = source.width || source.naturalWidth;
            const height = source.height || source.naturalHeight;
            if (!width || !height) return "";
            const scale = Math.min(1, HISTORY_THUMB_MAX_PX / Math.max(width, height));
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(width * scale));
            canvas.height = Math.max(1, Math.round(height * scale));
            canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
            if (bitmap && bitmap.close) bitmap.close();
            return canvas.toDataURL("image/jpeg", 0.72);
        } catch (_e) {
            return ""; // history still saves, just without a thumbnail
        }
    }

    function loadHistory() {
        try {
            const parsed = JSON.parse(localStorage.getItem(HISTORY_STORAGE_KEY) || "[]");
            return Array.isArray(parsed) ? parsed.filter((entry) => entry && entry.id) : [];
        } catch (_e) {
            return [];
        }
    }

    // Persist, shedding oldest entries (then the new thumbnail) if the
    // localStorage quota is hit. Returns how many older entries were shed.
    function persistHistory(entries) {
        let shed = 0;
        for (;;) {
            try {
                localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(entries));
                return { ok: true, shed, entries };
            } catch (_e) {
                if (entries.length > 1) {
                    entries = entries.slice(0, -1);
                    shed += 1;
                } else if (entries.length === 1 && entries[0].thumbnail) {
                    entries = [{ ...entries[0], thumbnail: "" }];
                } else {
                    return { ok: false, shed, entries };
                }
            }
        }
    }

    function historyStatus(message) {
        if (els.historyStatus) els.historyStatus.textContent = message;
    }

    function currentEvaluationEntry() {
        const inputs = {
            itemName: els.cockpitItemName.value.trim(),
            category: els.cockpitCategory.value,
            sellerAsk: els.cockpitSellerAsk.value,
            capacityWh: els.cockpitCapacity.value,
            retail: els.cockpitRetail.value,
            usedLow: els.cockpitUsedLow.value,
            usedMedian: els.cockpitUsedMedian.value,
            usedHigh: els.cockpitUsedHigh.value,
            condition: els.cockpitCondition.value,
            storage: els.cockpitStorage.value,
            source: cockpitSource()
        };
        return {
            id: `eval-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            savedAt: new Date().toISOString(),
            inputs,
            fileName: currentFileName,
            thumbnail: currentThumbnail,
            // Snapshot of the verdict as shown; restoring re-runs the
            // analysis against the live ledger, so numbers can refresh.
            result: {
                verdict: els.cockpitRecommendation.textContent,
                maxPay: els.cockpitMaxPay.textContent,
                bestAsk: els.cockpitBestAsk.textContent,
                acceptFloor: els.cockpitAcceptFloor.textContent,
                profit: els.cockpitProfit.textContent,
                allIn: els.cockpitAllIn ? els.cockpitAllIn.textContent : "",
                maxBuyAvg: els.cockpitMaxBuyAvg ? els.cockpitMaxBuyAvg.textContent : "",
                roi: els.cockpitRoi.textContent,
                verdictLine: els.cockpitVerdictLine && !els.cockpitVerdictLine.hidden ? els.cockpitVerdictLine.textContent : ""
            }
        };
    }

    function saveEvaluation() {
        analyzeCockpitCandidate(); // snapshot must match the inputs saved
        const entry = currentEvaluationEntry();
        if (!entry.inputs.itemName && !Number(entry.inputs.sellerAsk)) {
            historyStatus("Nothing to save yet — enter an item and seller ask first.");
            return;
        }
        const fingerprint = JSON.stringify(entry.inputs);
        // Re-saving the same inputs refreshes that entry instead of
        // stacking duplicates; newest first, capped at 20.
        const rest = loadHistory().filter((item) => JSON.stringify(item.inputs) !== fingerprint);
        const entries = [entry, ...rest].slice(0, HISTORY_MAX_ENTRIES);
        const persisted = persistHistory(entries);
        if (!persisted.ok) {
            historyStatus("Could not save — this browser's local storage is full or unavailable.");
            return;
        }
        renderHistory(persisted.entries);
        const shedNote = persisted.shed ? ` ${persisted.shed} oldest ${persisted.shed === 1 ? "entry was" : "entries were"} dropped to fit storage.` : "";
        const thumbNote = entry.thumbnail ? " with photo thumbnail" : "";
        historyStatus(`Saved "${entry.inputs.itemName || "evaluation"}"${thumbNote} (${persisted.entries.length}/${HISTORY_MAX_ENTRIES}) — stored only in this browser.${shedNote}`);
    }

    function verdictTone(verdict) {
        if (verdict === "GO") return "history-go";
        if (verdict === "MARGINAL") return "history-marginal";
        return "history-no-go";
    }

    function renderHistory(entries) {
        const list = entries || loadHistory();
        if (els.historyCount) els.historyCount.textContent = `${list.length} / ${HISTORY_MAX_ENTRIES} saved`;
        if (els.clearHistory) els.clearHistory.hidden = list.length === 0;
        if (!els.historyList) return;
        if (!list.length) {
            els.historyList.innerHTML = `<p class="helper-copy">No saved evaluations yet. Run an evaluation above and tap <strong>Save evaluation</strong> — the last ${HISTORY_MAX_ENTRIES} stay on this device for re-opening at the seller's location.</p>`;
            return;
        }
        els.historyList.innerHTML = list.map((entry) => {
            const inputs = entry.inputs || {};
            const result = entry.result || {};
            const when = entry.savedAt ? new Date(entry.savedAt) : null;
            const whenText = when && !Number.isNaN(when.getTime())
                ? when.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })
                : "";
            const thumb = typeof entry.thumbnail === "string" && entry.thumbnail.startsWith("data:image/")
                ? `<img class="history-thumb" src="${escapeAttr(entry.thumbnail)}" alt="">`
                : `<div class="history-thumb history-thumb-empty" aria-hidden="true">${escapeHtml((inputs.category || "?").slice(0, 1))}</div>`;
            const ask = Number(inputs.sellerAsk) ? money(Number(inputs.sellerAsk)) : "—";
            return `<article class="history-item">
                ${thumb}
                <div class="history-main">
                    <div class="history-title-row">
                        <strong>${escapeHtml(inputs.itemName || "Unnamed item")}</strong>
                        <span class="history-verdict ${verdictTone(result.verdict)}">${escapeHtml(result.verdict || "—")}</span>
                    </div>
                    <p class="history-meta">${escapeHtml(inputs.category || "")} · ${inputs.source === "ebay" ? "eBay delivered" : "Local pickup"} · ask ${ask}${result.allIn ? ` · all-in ${escapeHtml(result.allIn)}` : ""}${result.profit ? ` · expected profit ${escapeHtml(result.profit)}` : ""}</p>
                    <p class="history-meta">${escapeHtml(whenText)}${result.maxPay ? ` · max pay ${escapeHtml(result.maxPay)}` : ""}${result.bestAsk ? ` · best ask ${escapeHtml(result.bestAsk)}` : ""}</p>
                </div>
                <div class="history-actions">
                    <button type="button" class="nav-btn" data-history-restore="${escapeAttr(entry.id)}">Re-open</button>
                    <button type="button" class="reset-btn" data-history-delete="${escapeAttr(entry.id)}" aria-label="Delete saved evaluation">Delete</button>
                </div>
            </article>`;
        }).join("");
    }

    function restoreEvaluation(id) {
        const entry = loadHistory().find((item) => item.id === id);
        if (!entry) return;
        const inputs = entry.inputs || {};
        els.cockpitItemName.value = inputs.itemName || "";
        setCategory(inputs.category || "");
        els.cockpitSellerAsk.value = inputs.sellerAsk ?? "";
        els.cockpitCapacity.value = inputs.capacityWh ?? "";
        els.cockpitRetail.value = inputs.retail ?? "";
        els.cockpitUsedLow.value = inputs.usedLow ?? "";
        els.cockpitUsedMedian.value = inputs.usedMedian ?? "";
        els.cockpitUsedHigh.value = inputs.usedHigh ?? "";
        els.cockpitCondition.value = inputs.condition ?? "";
        if (inputs.storage) els.cockpitStorage.value = inputs.storage;
        document.querySelectorAll('input[name="cockpit-source"]').forEach((radio) => {
            radio.checked = radio.value === (inputs.source === "ebay" ? "ebay" : "local");
        });
        currentThumbnail = typeof entry.thumbnail === "string" && entry.thumbnail.startsWith("data:image/") ? entry.thumbnail : "";
        currentFileName = entry.fileName || "";
        if (currentThumbnail) {
            els.cockpitPreview.src = currentThumbnail;
            els.cockpitPreview.hidden = false;
            els.cockpitFileLabel.textContent = currentFileName || "Saved photo";
        } else {
            els.cockpitPreview.hidden = true;
            els.cockpitFileLabel.textContent = currentFileName || "Tap to upload a Facebook screenshot, item photo, or saved-ads PDF";
        }
        if (els.cockpitMatchList) els.cockpitMatchList.hidden = true;
        updateTrackRecord();
        analyzeCockpitCandidate();
        historyStatus(`Re-opened "${inputs.itemName || "evaluation"}" — verdict refreshed against the current ledger.`);
        document.querySelector(".private-cockpit")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }

    function deleteEvaluation(id) {
        const entries = loadHistory().filter((item) => item.id !== id);
        persistHistory(entries);
        renderHistory(entries);
        historyStatus(`Deleted. ${entries.length}/${HISTORY_MAX_ENTRIES} saved evaluations remain on this device.`);
    }

    function clearHistory() {
        try { localStorage.removeItem(HISTORY_STORAGE_KEY); } catch (_e) { /* render empty either way */ }
        renderHistory([]);
        historyStatus("Saved evaluations cleared from this device.");
    }

    // ---- Purchase evaluator: ledger matching + track record ----

    function normalizeText(value) {
        return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    }

    async function fetchGvizTable(sheetName, range) {
        const url = "https://docs.google.com/spreadsheets/d/12TELzT2bzIxdry3pyLvSv3hdWJpkdvGC25aSlvsBq94/gviz/tq?sheet=" + encodeURIComponent(sheetName) + "&range=" + encodeURIComponent(range) + "&headers=1&tqx=out:json";
        const response = await fetch(url, { cache: "no-store" });
        if (!response.ok) throw new Error(sheetName + " HTTP " + response.status);
        const text = await response.text();
        const start = text.indexOf("{");
        const end = text.lastIndexOf("}");
        if (start < 0 || end <= start) throw new Error(sheetName + " returned unexpected data");
        const table = JSON.parse(text.slice(start, end + 1)).table;
        const headers = (table.cols || []).map((column, index) => String(column.label || column.id || "Column " + (index + 1)).trim());
        return {
            headers,
            rows: (table.rows || []).map((row) => {
                const record = {};
                headers.forEach((header, colIndex) => {
                    const cell = row.c?.[colIndex];
                    record[header] = cell?.f ?? cell?.v ?? "";
                });
                return record;
            })
        };
    }

    async function refreshSalesLedger() {
        try {
            const table = await fetchGvizTable(SALES_SHEET, "A1:N1000");
            salesRecords = table.rows.filter((row) => String(row["Item Name"] || "").trim() !== "");
            try { localStorage.setItem(SALES_CACHE_KEY, JSON.stringify(salesRecords)); } catch (_e) {}
        } catch (error) {
            try { salesRecords = JSON.parse(localStorage.getItem(SALES_CACHE_KEY) || "[]"); } catch (_e) { salesRecords = []; }
        }
        rebuildMatchCorpus();
        populateCategoryOptions();
        updateTrackRecord();
        analyzeCockpitCandidate();
    }

    function rebuildMatchCorpus() {
        const byName = new Map();
        const addEntry = (name, category, sold) => {
            const cleanName = String(name || "").trim();
            if (!cleanName) return;
            const key = normalizeText(cleanName);
            if (!key) return;
            const entry = byName.get(key) || { name: cleanName, category: String(category || "Other").trim() || "Other", soldUnits: 0, inInventory: false };
            if (sold) entry.soldUnits += 1;
            else entry.inInventory = true;
            if (entry.category === "Other" && category && String(category).trim()) entry.category = String(category).trim();
            byName.set(key, entry);
        };
        salesRecords.forEach((row) => addEntry(row["Item Name"], row.Category, Number(parseMoney(row["Sale Price"])) > 0));
        inventoryRecords.forEach((record) => addEntry(record.name, record.category, false));
        matchCorpus = Array.from(byName.values()).sort((a, b) => b.soldUnits - a.soldUnits || a.name.localeCompare(b.name));
    }

    function scoreMatch(query, entry) {
        const queryTokens = normalizeText(query).split(" ").filter((token) => token.length >= 2);
        if (!queryTokens.length) return 0;
        const name = normalizeText(entry.name);
        const category = normalizeText(entry.category);
        let score = 0;
        for (const token of queryTokens) {
            if (name.split(" ").includes(token)) score += 3;
            else if (name.includes(token)) score += 2;
            else if (category.split(" ").includes(token)) score += 1;
            else return 0; // every token must hit the name or the category
        }
        if (name.includes(normalizeText(query))) score += 2;
        if (name.startsWith(normalizeText(query))) score += 1;
        score += Math.min(entry.soldUnits, 5) * 0.2;
        return score;
    }

    function fuzzyMatches(query, limit) {
        if (normalizeText(query).length < 2) return [];
        return matchCorpus
            .map((entry) => ({ entry, score: scoreMatch(query, entry) }))
            .filter((hit) => hit.score > 0)
            .sort((a, b) => b.score - a.score || b.entry.soldUnits - a.entry.soldUnits || a.entry.name.localeCompare(b.entry.name))
            .slice(0, limit || 5)
            .map((hit) => hit.entry);
    }

    function renderMatchSuggestions() {
        if (!els.cockpitMatchList) return;
        const query = els.cockpitItemName.value;
        const matches = fuzzyMatches(query, 5);
        if (!matches.length) {
            lastBestMatchKey = "";
            els.cockpitMatchList.hidden = true;
            els.cockpitMatchList.innerHTML = "";
            if (els.cockpitMatchStatus) els.cockpitMatchStatus.textContent = "No match in your ledger — category stats will be used once you pick a category.";
            updateTrackRecord();
            analyzeCockpitCandidate();
            return;
        }
        els.cockpitMatchList.innerHTML = matches.map((entry) => {
            const meta = entry.soldUnits > 0 ? `Sold ${entry.soldUnits}×` : (entry.inInventory ? "In inventory" : "In ledger");
            return `<button type="button" class="match-item" data-name="${escapeAttr(entry.name)}" data-category="${escapeAttr(entry.category)}"><strong>${escapeHtml(entry.name)}</strong><small>${escapeHtml(entry.category)} · ${escapeHtml(meta)}</small></button>`;
        }).join("");
        els.cockpitMatchList.hidden = false;
        if (els.cockpitMatchStatus) els.cockpitMatchStatus.textContent = `Best match: ${matches[0].name} (${matches[0].category}) — tap a suggestion to confirm, or keep typing.`;
        // Pre-fill the category from the best match, but only when the best
        // match itself changes, so a manual category pick is not overwritten.
        const bestKey = normalizeText(matches[0].name);
        if (bestKey !== lastBestMatchKey) {
            lastBestMatchKey = bestKey;
            setCategory(matches[0].category);
        }
        updateTrackRecord();
        analyzeCockpitCandidate();
    }

    function selectMatch(name, category) {
        els.cockpitItemName.value = name;
        setCategory(category);
        lastBestMatchKey = normalizeText(name);
        if (els.cockpitMatchList) {
            els.cockpitMatchList.hidden = true;
            els.cockpitMatchList.innerHTML = "";
        }
        if (els.cockpitMatchStatus) els.cockpitMatchStatus.textContent = `Matched: ${name} (${category}).`;
        updateTrackRecord();
        analyzeCockpitCandidate();
    }

    function setCategory(value) {
        const clean = String(value || "").trim();
        if (!clean || !els.cockpitCategory) return;
        if (!Array.from(els.cockpitCategory.options).some((opt) => opt.value === clean)) {
            const option = document.createElement("option");
            option.value = clean;
            option.textContent = clean;
            els.cockpitCategory.appendChild(option);
        }
        els.cockpitCategory.value = clean;
    }

    function populateCategoryOptions() {
        if (!els.cockpitCategory) return;
        const current = els.cockpitCategory.value;
        const categories = Array.from(new Set([
            ...salesRecords.map((row) => String(row.Category || "").trim()),
            ...inventoryRecords.map((record) => String(record.category || "").trim())
        ].filter(Boolean))).sort((a, b) => a.localeCompare(b));
        if (!categories.length) return;
        els.cockpitCategory.innerHTML = categories.map((category) => `<option value="${escapeAttr(category)}">${escapeHtml(category)}</option>`).join("");
        if (current && categories.includes(current)) els.cockpitCategory.value = current;
        else if (categories.includes("Power Station")) els.cockpitCategory.value = "Power Station";
    }

    function summarizeSales(rows) {
        const sold = rows.filter((row) => Number(parseMoney(row["Sale Price"])) > 0);
        if (!sold.length) return null;
        const nums = (key) => sold.map((row) => parseMoney(row[key])).filter((value) => value != null && !Number.isNaN(value));
        const avg = (values) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
        const median = (values) => {
            if (!values.length) return null;
            const sorted = [...values].sort((a, b) => a - b);
            const mid = Math.floor(sorted.length / 2);
            return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
        };
        const profits = nums("Gross Profit");
        return {
            units: sold.length,
            avgPaid: avg(nums("Cost Basis")),
            avgSale: avg(nums("Sale Price")),
            avgProfit: avg(profits),
            medianProfit: median(profits),
            avgRoi: avg(nums("Markup")),
            avgDays: avg(nums("Days to Sell"))
        };
    }

    function updateTrackRecord() {
        if (!els.cockpitTrackRecord) return;
        const nameQuery = normalizeText(els.cockpitItemName.value);
        const category = els.cockpitCategory ? els.cockpitCategory.value : "";
        let record = null;
        let scope = "";
        if (nameQuery) {
            const itemRows = salesRecords.filter((row) => normalizeText(row["Item Name"]) === nameQuery);
            if (itemRows.length) {
                record = summarizeSales(itemRows);
                scope = `Exact item: ${String(itemRows[0]["Item Name"]).trim()}`;
            }
        }
        if (!record && nameQuery) {
            // Unique fuzzy match: every query token hits exactly one sold
            // item in the ledger, so the track record is that item's, not
            // the category's. Ambiguous queries fall through to category.
            const soldMatching = matchCorpus.filter((entry) => entry.soldUnits > 0 && scoreMatch(els.cockpitItemName.value, entry) > 0);
            if (soldMatching.length === 1) {
                const itemRows = salesRecords.filter((row) => normalizeText(row["Item Name"]) === normalizeText(soldMatching[0].name));
                if (itemRows.length) {
                    record = summarizeSales(itemRows);
                    scope = `Exact item: ${soldMatching[0].name}`;
                }
            }
        }
        if (!record && category) {
            const catRows = salesRecords.filter((row) => String(row.Category || "").trim().toLowerCase() === category.trim().toLowerCase());
            if (catRows.length) {
                record = summarizeSales(catRows);
                scope = `Category: ${category}`;
            }
        }
        currentTrackRecord = record ? { ...record, scope } : null;
        if (!record) {
            els.cockpitTrackRecord.hidden = true;
            return;
        }
        els.cockpitTrackRecord.hidden = false;
        els.cockpitTrackScope.textContent = scope;
        els.cockpitTrUnits.textContent = String(record.units);
        els.cockpitTrPaid.textContent = money(record.avgPaid);
        els.cockpitTrSale.textContent = money(record.avgSale);
        els.cockpitTrProfit.textContent = money(record.avgProfit);
        els.cockpitTrMedian.textContent = money(record.medianProfit);
        els.cockpitTrRoi.textContent = pct(record.avgRoi);
        els.cockpitTrDays.textContent = record.avgDays == null ? "—" : `${Math.round(record.avgDays)} days`;
    }

    function isPowerStation(category, itemName) {
        const haystack = `${category || ""} ${itemName || ""}`.toLowerCase();
        return /power station|portable power|\bdelta\b|\briver\b|bluetti|ecoflow|anker solix|jackery|pecron|goal zero|\byeti\b/.test(haystack);
    }

    function pickupPremium(category, itemName, capacityWh) {
        if (!isPowerStation(category, itemName)) return { premium: 0, applies: false, known: true };
        if (!(capacityWh > 0)) return { premium: 0, applies: true, known: false };
        return {
            premium: capacityWh < PICKUP_PREMIUM_WH_THRESHOLD ? PICKUP_PREMIUM_SMALL_WH : PICKUP_PREMIUM_LARGE_WH,
            applies: true,
            known: true
        };
    }

    function cockpitSource() {
        const selected = document.querySelector('input[name="cockpit-source"]:checked');
        return selected ? selected.value : "local";
    }

    function allInCost(ask, source, category, itemName, capacityWh) {
        if (source === "ebay") {
            const tax = ask * EBAY_TAX_RATE;
            return { allIn: ask + tax, extra: tax, extraLabel: `+ ${money(tax)} tax (7.25% on full ask)`, premiumApplies: false, premiumKnown: true };
        }
        const premium = pickupPremium(category, itemName, capacityWh);
        return {
            allIn: ask + premium.premium,
            extra: premium.premium,
            extraLabel: premium.applies
                ? (premium.known ? `+ ${money(premium.premium)} pickup premium` : "+ pickup premium TBD — enter capacity (Wh)")
                : "no pickup premium",
            premiumApplies: premium.applies,
            premiumKnown: premium.known
        };
    }

    function escapeHtml(value) {
        return String(value)
            .replaceAll("&", "&amp;")
            .replaceAll("<", "&lt;")
            .replaceAll(">", "&gt;")
            .replaceAll('"', "&quot;")
            .replaceAll("'", "&#039;");
    }

    function escapeAttr(value) {
        return escapeHtml(value);
    }


    function toInventoryNumber(value) {
        const parsed = Number(String(value == null ? "" : value).replace(/[$,]/g, ""));
        return Number.isFinite(parsed) ? parsed : 0;
    }

    function inventoryRecordFromRow(headers, row, index) {
        const value = (name) => row[headers.indexOf(name)] ?? "";
        const currentAsk = toInventoryNumber(value("Current Ask")) || toInventoryNumber(value("Initial Ask"));
        return {
            id: String(value("Asset ID") || index),
            name: String(value("Item Name") || "Untitled item"),
            category: String(value("Category") || "Other"),
            status: String(value("Status") || ""),
            cost: toInventoryNumber(value("Cost Basis")),
            currentAsk,
            suggestedAsk: toInventoryNumber(value("Recommended Ask")),
            daysHeld: toInventoryNumber(value("Days Held")),
            listingUrl: String(value("Listing URL") || ""),
            pricingAction: String(value("Pricing Action") || ""),
            notes: String(value("Notes") || ""),
            newPriceAnchor: toInventoryNumber(value("New Price Anchor")),
            newPriceBasis: String(value("New Price Basis") || ""),
            newPriceSource: String(value("New Price Source") || "")
        };
    }

    function parseGvizInventory(text) {
        const start = text.indexOf("{");
        const end = text.lastIndexOf("}");
        if (start < 0 || end <= start) throw new Error("Unexpected inventory response");
        const table = JSON.parse(text.slice(start, end + 1)).table;
        const headers = (table.cols || []).map((column, index) => String(column.label || column.id || "Column "+(index + 1)).trim());
        return (table.rows || []).map((row, index) => {
            const values = headers.map((_, colIndex) => row.c?.[colIndex]?.f || row.c?.[colIndex]?.v || "");
            return inventoryRecordFromRow(headers, values, index);
        }).filter((record) => ["active", "inventory", "listed"].includes(record.status.toLowerCase()));
    }

    function retailReferenceFor(record) {
        if (record.newPriceAnchor > 0) {
            return {
                price: record.newPriceAnchor,
                label: record.newPriceBasis || "New-price reference",
                source: record.newPriceSource || "Groundbnb Store"
            };
        }
        return null;
    }

    function inventorySearchLink(record) {
        return "https://www.google.com/search?q=" + encodeURIComponent(record.name + " new price");
    }

    function inventoryPriceZone(value, record) {
        const retail = retailReferenceFor(record)?.price || 0;
        if (!(value > 0) || !(retail > 0)) return { tone: "zone-neutral", percent: null };
        const percent = (value / retail) * 100;
        if (percent < 35) return { tone: "zone-red", percent };
        if (percent < 65) return { tone: "zone-yellow", percent };
        return { tone: "zone-green", percent };
    }

    function inventoryMetric(label, value, record) {
        const zone = inventoryPriceZone(value, record);
        const ratio = zone.percent == null ? "" : "<small>"+escapeHtml(Math.round(zone.percent))+"% of new</small>";
        return '<div class="inventory-metric '+zone.tone+'"><span>'+escapeHtml(label)+'</span><strong>'+escapeHtml(money(value || null))+'</strong>'+ratio+'</div>';
    }


    function renderInventoryView() {
        const totalCost = inventoryRecords.reduce((sum, record) => sum + record.cost, 0);
        const totalAsk = inventoryRecords.reduce((sum, record) => sum + record.currentAsk, 0);
        els.inventoryCount.textContent = inventoryRecords.length.toLocaleString();
        els.inventoryCost.textContent = money(totalCost);
        els.inventoryAsking.textContent = money(totalAsk);
        if (!inventoryRecords.length) {
            els.inventoryGrid.innerHTML = '<div class="empty-state">No active inventory was returned from Groundbnb Store.</div>';
            return;
        }
        const items = [...inventoryRecords].sort((a, b) => b.daysHeld - a.daysHeld || a.name.localeCompare(b.name));
        els.inventoryGrid.innerHTML = items.map((record) => {
            const listing = record.listingUrl ? '<a class="inventory-link secondary" href="'+escapeAttr(record.listingUrl)+'" target="_blank" rel="noopener">Open listing</a>' : "";
            return '<article class="inventory-card" tabindex="0" role="button" data-inventory-id="'+escapeAttr(record.id)+'" aria-label="Open price positioning for '+escapeAttr(record.name)+'">'
                + '<div class="inventory-card-top"><div><span class="inventory-category">'+escapeHtml(record.category)+'</span><h3>'+escapeHtml(record.name)+'</h3><p>'+escapeHtml(record.id)+' · '+escapeHtml(String(record.daysHeld))+' days held</p></div><span class="inventory-status">'+escapeHtml(record.status)+'</span></div>'
                + '<div class="inventory-metrics">'+inventoryMetric("Cost", record.cost, record)+inventoryMetric("Your ask", record.currentAsk, record)+inventoryMetric("Suggested ask", record.suggestedAsk, record)+'</div>'
                + '<div class="inventory-actions"><a class="inventory-link" href="'+inventorySearchLink(record)+'" target="_blank" rel="noopener">Compare current new price ↗</a>'+listing+'</div>'
                + (record.pricingAction ? '<p class="inventory-action">Pricing action: '+escapeHtml(record.pricingAction)+'</p>' : '') + '</article>';
        }).join("");
        if (!selectedInventoryId || !inventoryRecords.some((record) => record.id === selectedInventoryId)) selectedInventoryId = inventoryRecords[0]?.id || null;
        renderInventoryDetail();
    }

    function renderInventoryDetail() {
        const record = inventoryRecords.find((item) => item.id === selectedInventoryId);
        if (!record) { els.inventoryDetail.hidden = true; return; }
        const reference = retailReferenceFor(record);
        const retail = reference?.price || 0;
        const priceValues = [record.cost, record.currentAsk, record.suggestedAsk].filter((value) => value > 0);
        const fallbackMax = Math.max(100, ...priceValues) * 1.12;
        const toPercentOfNew = (value) => retail > 0 ? (value / retail) * 100 : 0;
        const pos = (value) => retail > 0
            ? Math.max(2, Math.min(96, toPercentOfNew(value)))
            : Math.max(2, Math.min(96, (value / fallbackMax) * 100));
        const markers = [
            [record.cost, "Paid cost", "cost-marker"],
            [record.suggestedAsk, "Suggested ask", "suggested-marker"],
            [record.currentAsk, "Your ask", "ask-marker"],
            ...(retail ? [[retail, "New-price anchor", "retail-marker"]] : [])
        ].filter(([value]) => value > 0);
        els.inventoryDetail.hidden = false;
        els.inventoryDetailTitle.textContent = record.name;
        els.inventoryDetailMeta.textContent = record.category + " · " + record.id + " · " + record.daysHeld + " days held";
        els.inventoryDetailNewLink.href = inventorySearchLink(record);
        els.inventoryRetailPrice.value = retail || "";
        els.inventoryRetailContext.textContent = reference
            ? reference.label + " · " + reference.source + " · This is the 100% anchor."
            : "No new-price reference yet. Showing a dollar scale until you enter a verified current price or estimated original MSRP.";
        els.inventoryPriceMarkers.innerHTML = markers.map(([value, label, tone]) => {
            const suffix = retail ? " · " + Math.round(toPercentOfNew(value)) + "%" : "";
            return `<span class="inventory-marker ${tone}" style="left:${pos(value)}%"><b>${escapeHtml(label)}</b><strong>${escapeHtml(money(value))}${suffix}</strong></span>`;
        }).join("");
        els.inventoryPriceLegend.innerHTML = retail
            ? `<span>0%</span><span>50% of new</span><span>100% new = ${escapeHtml(money(retail))}</span>`
            : `<span>Dollar scale: $0 to ${escapeHtml(money(fallbackMax))}</span><span>Add a new-price reference for the 100%-of-new view.</span>`;
    }
    async function refreshInventory() {
        const url = "https://docs.google.com/spreadsheets/d/12TELzT2bzIxdry3pyLvSv3hdWJpkdvGC25aSlvsBq94/gviz/tq?sheet=" + encodeURIComponent(INVENTORY_SHEET) + "&range=A1:AE1000&headers=1&tqx=out:json";
        try {
            const response = await fetch(url, { cache: "no-store" });
            if (!response.ok) throw new Error("Inventory HTTP " + response.status);
            inventoryRecords = parseGvizInventory(await response.text());
            try { localStorage.setItem(INVENTORY_CACHE_KEY, JSON.stringify(inventoryRecords)); } catch (_e) {}
            els.inventoryStatus.textContent = "Live active inventory from Groundbnb Store";
        } catch (error) {
            try { inventoryRecords = JSON.parse(localStorage.getItem(INVENTORY_CACHE_KEY) || "[]"); } catch (_e) { inventoryRecords = []; }
            els.inventoryStatus.textContent = inventoryRecords.length ? "Showing last cached Groundbnb inventory" : "Could not load inventory: " + error.message;
        }
        renderInventoryView();
        rebuildMatchCorpus();
        populateCategoryOptions();
        updateTrackRecord();
        analyzeCockpitCandidate();
    }

    function setTrackerMode(mode) {
        trackerMode = mode === "inventory" ? "inventory" : "opportunities";
        document.body.dataset.trackerMode = trackerMode;
        els.inventoryView.hidden = trackerMode !== "inventory";
        els.modeButtons.forEach((button) => {
            const active = button.dataset.trackerMode === trackerMode;
            button.classList.toggle("active", active);
            button.setAttribute("aria-pressed", String(active));
        });
        if (trackerMode === "inventory" && !inventoryRecords.length) void refreshInventory();
    }

    function initInventoryView() {
        els.modeButtons.forEach((button) => button.addEventListener("click", () => setTrackerMode(button.dataset.trackerMode)));
        els.inventoryGrid.addEventListener("click", (event) => {
            if (event.target.closest("a")) return;
            const card = event.target.closest("[data-inventory-id]");
            if (!card) return;
            selectedInventoryId = card.dataset.inventoryId;
            renderInventoryDetail();
            els.inventoryDetail.scrollIntoView({ behavior: "smooth", block: "nearest" });
        });
        els.inventoryGrid.addEventListener("keydown", (event) => {
            if (!["Enter", " "].includes(event.key)) return;
            const card = event.target.closest("[data-inventory-id]");
            if (!card) return;
            event.preventDefault();
            selectedInventoryId = card.dataset.inventoryId;
            renderInventoryDetail();
        });

        setTrackerMode("opportunities");
        void refreshInventory();
    }

    function bindEvents() {
        [els.search, els.location, els.verdict, els.kpi, els.sort].forEach((el) => {
            el.addEventListener("input", applyFilters);
            el.addEventListener("change", applyFilters);
        });
        els.scaleMax.addEventListener("change", () => {
            try {
                localStorage.setItem(SCALE_MAX_STORAGE_KEY, els.scaleMax.value);
            } catch (_e) {
                // Ignore storage failures
            }
            renderDetail();
        });
        els.reset.addEventListener("click", () => {
            els.search.value = "";
            els.location.value = "all";
            els.verdict.value = "all";
            els.kpi.value = "all";
            els.sort.value = "roi-desc";
            applyFilters();
        });
        els.prev.addEventListener("click", () => moveSelection(-1));
        els.next.addEventListener("click", () => moveSelection(1));
        els.list.addEventListener("click", (event) => {
            const button = event.target.closest(".record-item");
            if (!button) return;
            state.selectedId = Number(button.dataset.id);
            render();
        });
        [
            els.cockpitItemName,
            els.cockpitSellerAsk,
            els.cockpitCapacity,
            els.cockpitRetail,
            els.cockpitUsedLow,
            els.cockpitUsedMedian,
            els.cockpitUsedHigh,
            els.cockpitCondition,
            els.cockpitStorage
        ].filter(Boolean).forEach((el) => {
            el.addEventListener("input", analyzeCockpitCandidate);
            el.addEventListener("change", analyzeCockpitCandidate);
        });
        els.useSelectedRecord?.addEventListener("click", loadSelectedRecordIntoCockpit);
        els.cockpitFile?.addEventListener("change", handleCockpitFile);
        els.saveEvaluation?.addEventListener("click", saveEvaluation);
        els.clearHistory?.addEventListener("click", clearHistory);
        els.historyList?.addEventListener("click", (event) => {
            const restore = event.target.closest("[data-history-restore]");
            if (restore) { restoreEvaluation(restore.dataset.historyRestore); return; }
            const remove = event.target.closest("[data-history-delete]");
            if (remove) deleteEvaluation(remove.dataset.historyDelete);
        });
        els.cockpitItemName?.addEventListener("input", renderMatchSuggestions);
        els.cockpitMatchList?.addEventListener("click", (event) => {
            const button = event.target.closest(".match-item");
            if (!button) return;
            selectMatch(button.dataset.name, button.dataset.category);
        });
        document.addEventListener("click", (event) => {
            if (!event.target.closest(".match-wrap") && els.cockpitMatchList) els.cockpitMatchList.hidden = true;
        });
        els.cockpitCategory?.addEventListener("change", () => {
            updateTrackRecord();
            analyzeCockpitCandidate();
        });
        document.querySelectorAll('input[name="cockpit-source"]').forEach((radio) => {
            radio.addEventListener("change", analyzeCockpitCandidate);
        });
        els.copyCockpitPrompt?.addEventListener("click", async () => {
            const text = cockpitPrompt();
            try {
                await navigator.clipboard.writeText(text);
                els.copyCockpitPrompt.textContent = "Prompt Copied";
                setTimeout(() => { els.copyCockpitPrompt.textContent = "Copy AI Prompt"; }, 1400);
            } catch (_e) {
                window.prompt("Copy this AI prompt", text);
            }
        });
    }

    try {
        const savedScale = localStorage.getItem(SCALE_MAX_STORAGE_KEY);
        if (savedScale && Array.from(els.scaleMax.options).some((opt) => opt.value === savedScale)) {
            els.scaleMax.value = savedScale;
        }
    } catch (_e) {
        // Ignore storage failures
    }

    buildFilters();
    bindEvents();
    applyFilters();
    analyzeCockpitCandidate();
    renderHistory();
    initInventoryView();
    void refreshSalesLedger();
})();
