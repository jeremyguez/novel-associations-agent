// Novel Associations Agent JavaScript

document.addEventListener('DOMContentLoaded', function() {
    // --- COMMON ELEMENTS ---
    const geneInput = document.getElementById('header-gene-input');
    const phenotypeInput = document.getElementById('header-phenotype-input');
    const searchBtn = document.getElementById('header-search-btn');
    const toggleAdvancedBtn = document.getElementById('toggle-advanced-btn');
    const advancedPanel = document.getElementById('advanced-panel');
    const modelSelect = document.getElementById('model-select-novel');
    const temperatureInput = document.getElementById('temperature-novel');
    const delayInput = document.getElementById('delay-novel');
    const maxPrimaryInput = document.getElementById('max-primary-novel');
    const maxSecondaryInput = document.getElementById('max-secondary-novel');

    function clampMaxArticles(rawValue, fallback, minVal = 1) {
        const n = parseInt(rawValue, 10);
        if (Number.isNaN(n)) return fallback;
        return Math.min(50, Math.max(minVal, n));
    }
    const contentPanel = document.querySelector('.content-panel');
    const singleColumnLayout = document.querySelector('.single-column-layout');

    // --- TAB NAVIGATION ---
    const tabLinks = document.querySelectorAll('.header-tab-btn'); // Updated selector
    const tabContents = document.querySelectorAll('.tab-content');

    tabLinks.forEach(link => {
        link.addEventListener('click', () => {
            const tabName = link.dataset.tab;

            tabLinks.forEach(l => l.classList.remove('active'));
            link.classList.add('active');

            tabContents.forEach(content => {
                if (content.id === tabName) {
                    content.classList.add('active');
                } else {
                    content.classList.remove('active');
                }
            });

            // When switching tabs, handle layout per tab
            if (tabName === 'batch-upload') {
                contentPanel?.classList.remove('results-visible');
                singleColumnLayout?.classList.remove('results-wide');
            } else if (tabName === 'single-analysis' && hasResultsShown) {
                welcomeSection?.classList.add('hidden');
                resultsSection?.classList.remove('hidden');
                resultsContent?.classList.remove('hidden');
                contentPanel?.classList.add('results-visible');
                singleColumnLayout?.classList.add('results-wide');
            }
        });
    });

    // Advanced panel toggle
    toggleAdvancedBtn?.addEventListener('click', () => {
        const isHidden = advancedPanel.classList.contains('hidden');
        if (isHidden) {
            advancedPanel.classList.remove('hidden');
            toggleAdvancedBtn.classList.add('open');
        } else {
            advancedPanel.classList.add('hidden');
            toggleAdvancedBtn.classList.remove('open');
        }
    });

    // --- SINGLE ANALYSIS ---
    const resultsSection = document.getElementById('results-section');
    const resultsContent = document.getElementById('results-content');
    const loader = document.getElementById('loader');
    const errorMessage = document.getElementById('error-message');
    const welcomeSection = document.querySelector('.welcome-section');
    const expressionPlaceholder = document.getElementById('expression-placeholder');
    const expressionContainer = document.getElementById('tissue-expression-container');
    const expressionHeatmap = document.getElementById('tissue-expression-heatmap');
    let hasResultsShown = false;

    let batchData = []; // To store file data for batch processing

    // Check for URL parameters and auto-launch search
    const urlParams = new URLSearchParams(window.location.search);
    const geneParam = urlParams.get('gene');
    // Accept both 'phenotype' and 'disease' parameters
    const phenotypeParam = urlParams.get('phenotype') || urlParams.get('disease');
    
    if (geneParam && phenotypeParam) {
        // Fill the input fields
        geneInput.value = geneParam;
        phenotypeInput.value = phenotypeParam;
        
        // Auto-launch the search as a single search (so UI updates)
        setTimeout(() => {
            handleSearch();
        }, 500); // Small delay to ensure page is fully loaded
    }
    
    // Accordion functionality
    function setupAccordions() {
        const justificationToggle = document.getElementById('justification-toggle');
        const articlesToggle = document.getElementById('articles-toggle');
        
        if (justificationToggle) {
            justificationToggle.addEventListener('click', function() {
                toggleAccordion('justification-content', this);
            });
        }
        
        if (articlesToggle) {
            articlesToggle.addEventListener('click', function() {
                toggleAccordion('articles-content', this);
            });
        }
    }
    
    function toggleAccordion(contentId, toggleButton) {
        const content = document.getElementById(contentId);
        const isOpen = content.style.display !== 'none';
        
        if (isOpen) {
            content.style.display = 'none';
            toggleButton.classList.remove('open');
            toggleButton.querySelector('.toggle-icon').textContent = '+';
        } else {
            content.style.display = 'block';
            toggleButton.classList.add('open');
            toggleButton.querySelector('.toggle-icon').textContent = '−';
        }
    }
    
    // Initialize accordions
    setupAccordions();

    // Explicitly call without arguments to avoid passing the click event
    searchBtn.addEventListener('click', () => handleSearch());
    
    // Allow Enter key to trigger search
    geneInput.addEventListener('keypress', function(e) {
        if (e.key === 'Enter') searchBtn.click();
    });
    
    phenotypeInput.addEventListener('keypress', function(e) {
        if (e.key === 'Enter') searchBtn.click();
    });
    
    // The handleSearch function is now called with gene and phenotype arguments
    // It's used by both single search and batch processing
    async function handleSearch(gene, phenotype) {
        
        // This function can be called from single search or batch search
        // We only manipulate the UI if it's a single search.
        // A single search is identified by handleSearch() being called with no arguments.
        const isSingleSearch = (gene === undefined && phenotype === undefined);
        
        if (isSingleSearch) {
            gene = geneInput.value.trim();
            phenotype = phenotypeInput.value.trim();
            
            // Create permalink for the search
            if (gene && phenotype) {
                const newUrl = `/novel-associations?gene=${encodeURIComponent(gene)}&phenotype=${encodeURIComponent(phenotype)}`;
                window.history.pushState({gene, phenotype}, '', newUrl);
            }
    
            if (!gene || !phenotype) {
                alert('Please enter both a gene and a phenotype.');
                return null;
            }
            
            // Hide welcome section and show results section
            welcomeSection.classList.add('hidden');
            resultsSection.classList.remove('hidden');
            loader.classList.remove('hidden');
            resultsContent.classList.add('hidden');
            errorMessage.classList.add('hidden');
            if (contentPanel) {
                contentPanel.classList.add('results-visible');
            }
            if (singleColumnLayout) {
                singleColumnLayout.classList.add('results-wide');
            }
        }

        try {
            const response = await fetch('/api/novel/assess_novelty', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({
                    gene_name: gene,
                    phenotype: phenotype,
                    model: modelSelect?.value || 'claude-haiku-4-5',
                    temperature: (() => {
                        const t = parseFloat(temperatureInput?.value);
                        if (Number.isNaN(t)) return 0.0;
                        return Math.min(Math.max(t, 0), 1);
                    })(),
                    delay: (() => {
                        const raw = parseFloat(delayInput?.value);
                        if (Number.isNaN(raw)) return 100;
                        return Math.max(0, raw);
                    })(),
                    max_primary: clampMaxArticles(maxPrimaryInput?.value, 30),
                    max_secondary: clampMaxArticles(maxSecondaryInput?.value, 20, 0)
                })
            });

            const data = await response.json();

            if (isSingleSearch) {
                loader.classList.add('hidden');
            }

            if (!response.ok) {
                const isMissingKey = response.status === 401 || data.code === 'no_anthropic_key';
                const message = isMissingKey
                    ? 'No Anthropic API key configured. Open Settings (top right) to add one, or browse the pre-computed AoU results from the Batch Upload tab.'
                    : (data.error || 'An error occurred during the analysis.');
                if (isSingleSearch) {
                    errorMessage.textContent = message;
                    errorMessage.classList.remove('hidden');
                    if (isMissingKey) {
                        const settingsBtn = document.getElementById('open-settings-btn');
                        if (settingsBtn) settingsBtn.classList.add('attention');
                    }
                }
                console.error(`Error for ${gene}-${phenotype}:`, data.error);
                return { error: message, code: data.code };
            }

            if (isSingleSearch) {
                displayResults(data);
                resultsContent.classList.remove('hidden');
                hasResultsShown = true;
            }
            return data;

        } catch (error) {
            if (isSingleSearch) {
                loader.classList.add('hidden');
                errorMessage.textContent = 'Failed to connect to the server. Please try again.';
                errorMessage.classList.remove('hidden');
            }
            console.error(`Error for ${gene}-${phenotype}:`, error);
            return { error: 'Failed to connect to the server' };
        }
    }

    function displayResults(data) {
        // Switch to the single analysis tab to show details
        document.querySelector('.header-tab-btn[data-tab="single-analysis"]').click();

        // Fill the main search inputs
        geneInput.value = data.gene_name;
        phenotypeInput.value = data.phenotype;
        
        // Hide welcome and show results
        welcomeSection.classList.add('hidden');
        resultsSection.classList.remove('hidden');
        resultsContent.classList.remove('hidden');
        loader.classList.add('hidden');
        errorMessage.classList.add('hidden');

        // Update gene and phenotype
        document.getElementById('result-gene').textContent = data.gene_name;
        const geneAliasesEl = document.getElementById('result-gene-aliases');
        if (geneAliasesEl) {
            const aliases = data.gene_aliases || [];
            if (aliases.length > 0) {
                // Build: ", Aliases and previous names: a, b"
                geneAliasesEl.innerHTML = '';
                const leading = document.createTextNode(', ');
                const strong = document.createElement('strong');
                strong.textContent = 'Aliases and previous names:';
                geneAliasesEl.appendChild(leading);
                geneAliasesEl.appendChild(strong);
                geneAliasesEl.appendChild(document.createTextNode(` ${aliases.join(', ')}`));
                geneAliasesEl.style.display = 'inline';
            } else {
                geneAliasesEl.textContent = '';
                geneAliasesEl.style.display = 'none';
            }
        }
        document.getElementById('result-phenotype').textContent = data.phenotype;
        
        // Display synonyms if any
        const synonymsSection = document.getElementById('synonyms-section');
        const synonymsList = document.getElementById('synonyms-list');
        
        if (data.synonyms && data.synonyms.length > 0) {
            synonymsList.textContent = data.synonyms.join(', ');
            synonymsSection.style.display = 'block';
        } else {
            synonymsSection.style.display = 'none';
        }
        
        // Display verdict with appropriate highlight while showing all options
        const verdictContainer = document.getElementById('result-verdict');
        if (verdictContainer) {
            const verdictOptions = verdictContainer.querySelectorAll('.verdict-option');
            const normalizedVerdict = normalizeVerdict(data.verdict) || 'novel';
            
            verdictOptions.forEach(option => {
                if (option.dataset.verdict === normalizedVerdict) {
                    option.classList.add('active');
                } else {
                    option.classList.remove('active');
                }
            });
        }

        // Display Open Targets verdict (second line)
        const otVerdictContainer = document.getElementById('result-verdict-ot');
        if (otVerdictContainer) {
            const otOptions = otVerdictContainer.querySelectorAll('.verdict-option');
            const normalizedOt = normalizeVerdict(data.open_targets_verdict) || 'novel';
            otOptions.forEach(option => {
                if (option.dataset.verdict === normalizedOt) {
                    option.classList.add('active');
                } else {
                    option.classList.remove('active');
                }
            });
            const otScoreEl = document.getElementById('ot-max-score');
            if (otScoreEl) {
                const val = data.open_targets_max_score;
                otScoreEl.textContent = (val === null || val === undefined) ? '- Max score: N/A' : `- Max score: ${Number(val).toFixed(3)}`;
            }
        }
        
        // Display justification
        document.getElementById('result-justification-text').textContent = data.justification;
        
        // Display article count
        document.getElementById('articles-found').textContent = data.articles_found;
        // Display run price if available
        const priceEl = document.getElementById('run-price');
        if (priceEl) {
            priceEl.textContent = formatPrice(data.run_price_total);
        }

        // Load expression heatmap
        loadExpressionHeatmap(data.gene_name);
        
        // Display separate lists for literature and Open Targets inside same card
        const articlesCard = document.getElementById('articles-card');
        const combinedList = document.getElementById('articles-combined-list');
        combinedList.innerHTML = '';

        const litArticles = data.cited_articles || [];
        const otArticles = data.open_targets_articles || [];

        const hasLit = litArticles.length > 0;
        const hasOt = otArticles.length > 0;

        const appendSectionTitle = (text) => {
            const li = document.createElement('li');
            li.classList.add('citations-section-title');
            li.textContent = text;
            combinedList.appendChild(li);
        };

        if (hasLit) {
            appendSectionTitle('Literature search');
            litArticles.forEach(article => {
                const li = document.createElement('li');
                const a = document.createElement('a');
                a.href = article.url;
                a.target = '_blank';
                a.textContent = `${article.title} (PMID: ${article.pmid})`;
                li.appendChild(a);
                combinedList.appendChild(li);
            });
        }

        if (hasOt) {
            appendSectionTitle('Open target search');
            otArticles.forEach(article => {
                const li = document.createElement('li');
                const a = document.createElement('a');
                a.href = article.pmid ? `https://pubmed.ncbi.nlm.nih.gov/${article.pmid}/` : '#';
                a.target = '_blank';
                a.textContent = `${article.title || '(Title not available)'} (PMID: ${article.pmid || 'N/A'})`;
                li.appendChild(a);
                combinedList.appendChild(li);
            });
        }

        if (!hasLit && !hasOt) {
            const li = document.createElement('li');
            li.classList.add('citations-empty');
            li.textContent = 'No supporting articles found.';
            combinedList.appendChild(li);
        }

        if (articlesCard) articlesCard.style.display = 'block';
    }

    function showExpressionPlaceholder(message) {
        if (expressionPlaceholder) {
            expressionPlaceholder.textContent = message;
            expressionPlaceholder.classList.remove('hidden');
        }
        if (expressionContainer) {
            expressionContainer.style.display = 'none';
        }
        if (expressionHeatmap) {
            expressionHeatmap.innerHTML = '';
        }
    }

    async function loadExpressionHeatmap(geneName) {
        if (!geneName || !expressionContainer || !expressionHeatmap) return;

        showExpressionPlaceholder('Chargement des données d’expression...');

        try {
            const response = await fetch(`/api/get_top_tissues?gene_name=${encodeURIComponent(geneName)}`);

            if (!response.ok) {
                showExpressionPlaceholder('Expression non disponible.');
                return;
            }

            const data = await response.json();
            const tissues = data.tissues || [];

            if (!tissues.length) {
                showExpressionPlaceholder('Aucune donnée d’expression trouvée.');
                return;
            }

            // Clear and populate heatmap
            expressionHeatmap.innerHTML = '';

            const maxTpm = Math.max(...tissues.map(t => t.tpm));

            tissues.forEach(tissue => {
                const cell = document.createElement('div');
                cell.className = 'tissue-cell';

                const box = document.createElement('div');
                box.className = 'tissue-box';

                const intensity = maxTpm > 0 ? tissue.tpm / maxTpm : 0;
                const hue = 220; // blue
                const saturation = 70;
                const lightness = 95 - (intensity * 55); // 95% to 40%
                box.style.backgroundColor = `hsl(${hue}, ${saturation}%, ${lightness}%)`;

                const tooltip = document.createElement('div');
                tooltip.className = 'tissue-tooltip';
                tooltip.textContent = `${tissue.tpm.toFixed(2)} TPM`;
                box.appendChild(tooltip);

                const label = document.createElement('div');
                label.className = 'tissue-label';
                let shortName = tissue.tissue
                    .replace('Brain - ', '')
                    .replace('Cells - ', '')
                    .replace('Adipose - ', 'Adipose ')
                    .replace('Artery - ', '')
                    .replace('Colon - ', 'Colon ')
                    .replace('Esophagus - ', 'Esoph. ')
                    .replace('Heart - ', 'Heart ')
                    .replace('Skin - ', 'Skin ')
                    .replace('Kidney - ', 'Kidney ')
                    .replace(' (Omentum)', '')
                    .replace(' (basal ganglia)', '')
                    .replace('EBV-transformed lymphocytes', 'Lymphocytes')
                    .replace('Cultured fibroblasts', 'Fibroblasts');
                label.textContent = shortName;
                label.title = tissue.tissue;

                cell.appendChild(box);
                cell.appendChild(label);
                expressionHeatmap.appendChild(cell);
            });

            expressionPlaceholder?.classList.add('hidden');
            expressionContainer.style.display = 'block';
        } catch (error) {
            console.error('Error loading tissue expression:', error);
            showExpressionPlaceholder('Erreur lors du chargement de l’expression.');
        }
    }

    function formatPrice(val) {
        if (val === null || val === undefined) return 'N/A';
        const num = Number(val);
        if (Number.isNaN(num)) return 'N/A';
        return `$${num.toFixed(4)}`;
    }

    // --- BATCH UPLOAD ---
    const uploadArea = document.getElementById('upload-area');
    const fileInput = document.getElementById('file-input');
    const fileInfo = document.getElementById('file-info');
    const fileNameDisplay = document.getElementById('file-name');
    const geneColumnName = document.getElementById('gene-column-name');
    const phenotypeColumnName = document.getElementById('phenotype-column-name');
    const pvalueColumnName = document.getElementById('pvalue-column-name');
    const geneColumnsList = document.getElementById('gene-columns-list');
    const phenotypeColumnsList = document.getElementById('phenotype-columns-list');
    const pvalueColumnsList = document.getElementById('pvalue-columns-list');
    const columnError = document.getElementById('column-error');
    const geneColumnsMenu = document.getElementById('gene-columns-menu');
    const phenotypeColumnsMenu = document.getElementById('phenotype-columns-menu');
    const pvalueColumnsMenu = document.getElementById('pvalue-columns-menu');
    const geneColumnsDropdown = document.getElementById('gene-column-dropdown');
    const phenotypeColumnsDropdown = document.getElementById('phenotype-column-dropdown');
    const pvalueColumnsDropdown = document.getElementById('pvalue-column-dropdown');
    const batchIntro = document.querySelector('#batch-upload .batch-intro');
    const batchInitial = document.getElementById('batch-initial');
    const batchResultsLayout = document.getElementById('batch-results-layout');
    const batchUploadTab = document.getElementById('batch-upload');
    const bodyEl = document.querySelector('body');
    const runAoUBtn = document.getElementById('run-aou-btn');
    const runDuncanBtn = document.getElementById('run-duncan-btn');
    const runBatchBtn = document.getElementById('run-batch-btn');
    const batchProgress = document.getElementById('batch-progress');
    const progressBar = document.getElementById('progress-bar');
    const progressText = document.getElementById('progress-text');
    const timeEstimation = document.getElementById('time-estimation');
    const batchResults = document.getElementById('batch-results');
    const resultsGrid = document.getElementById('results-grid');
    // Dynamic container for matrix filter chip (created if absent)
    let matrixFilterChip = document.getElementById('matrix-filter-chip');
    if (!matrixFilterChip && batchResults) {
        matrixFilterChip = document.createElement('div');
        matrixFilterChip.id = 'matrix-filter-chip';
        matrixFilterChip.className = 'matrix-filter-chip hidden';
        batchResults.insertBefore(matrixFilterChip, resultsGrid);
    }
    const paginationContainer = document.getElementById('batch-pagination');
    const prevBtn = document.getElementById('batch-prev');
    const nextBtn = document.getElementById('batch-next');
    const pageInfo = document.getElementById('batch-page-info');
    const pageButtons = document.getElementById('batch-page-buttons');
    const pageSize = 7;
    let currentPage = 1;
    const plotPanel = document.getElementById('batch-plot-panel');
    const downloadResultsBtn = document.getElementById('download-results-btn');
    const pvaluePlotToggle = document.getElementById('pvalue-plot-toggle');
    const pvaluePlotModeLabel = document.getElementById('pvalue-plot-mode-label');

    let batchResultsData = []; // To store full results for download
    let tsvHeaders = [];
    let tsvRows = [];
    let pvaluePlotType = 'violin'; // 'scatter' or 'violin'

    const setPvalueModeLabel = () => {
        if (pvaluePlotModeLabel) {
            pvaluePlotModeLabel.textContent = pvaluePlotType === 'scatter' ? 'Scatter' : 'Violin';
        }
    };

    // Handle file selection
    uploadArea.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', (e) => handleFile(e.target.files[0]));

    // Handle drag and drop
    uploadArea.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.stopPropagation();
        uploadArea.classList.add('dragging');
    });

    uploadArea.addEventListener('dragleave', (e) => {
        e.preventDefault();
        e.stopPropagation();
        uploadArea.classList.remove('dragging');
    });

    uploadArea.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        uploadArea.classList.remove('dragging');
        const file = e.dataTransfer.files[0];
        handleFile(file);
    });

    async function loadAoUPreset() {
        try {
            const resp = await fetch('/api/novel/aou_tsv');
            if (!resp.ok) {
                throw new Error('Failed to load AoU preset TSV');
            }
            const payload = await resp.json();
            if (!payload.tsv) {
                throw new Error('AoU preset TSV is empty');
            }

            parseDelimitedFile(payload.tsv);
            fileNameDisplay.textContent = 'AoU_results.tsv (preset)';
            geneColumnName.value = 'gene_symbol';
            phenotypeColumnName.value = 'description';
            pvalueColumnName.value = 'META_Pvalue_Burden';
            updateBatchDataFromSelection();
            fileInfo.classList.remove('hidden');
            uploadArea.classList.add('hidden');
            columnError.classList.add('hidden');

            // Launch analysis immediately with the AoU preset
            await runBatchAnalysis();
        } catch (error) {
            alert(error.message || 'Failed to load AoU preset.');
            console.error('AoU preset error:', error);
        }
    }

    async function loadDuncanPreset() {
        try {
            const resp = await fetch('/api/novel/duncan_tsv');
            if (!resp.ok) {
                throw new Error('Failed to load Duncan preset TSV');
            }
            const payload = await resp.json();
            if (!payload.tsv) {
                throw new Error('Duncan preset TSV is empty');
            }

            parseDelimitedFile(payload.tsv);
            fileNameDisplay.textContent = 'Duncan_results.tsv (preset)';
            geneColumnName.value = 'external_gene_name';
            phenotypeColumnName.value = 'phenotype_full';
            pvalueColumnName.value = 'min_pvalue';
            updateBatchDataFromSelection();
            fileInfo.classList.remove('hidden');
            uploadArea.classList.add('hidden');
            columnError.classList.add('hidden');

            // Launch analysis immediately with the Duncan preset
            await runBatchAnalysis();
        } catch (error) {
            alert(error.message || 'Failed to load Duncan preset.');
            console.error('Duncan preset error:', error);
        }
    }

    function handleFile(file) {
        if (!file) return;
        const validExtensions = ['.tsv', '.csv', '.txt'];
        const validTypes = ['text/tab-separated-values', 'text/csv', 'text/plain'];
        const hasValidExt = validExtensions.some(ext => file.name.toLowerCase().endsWith(ext));
        const hasValidType = validTypes.includes(file.type);
        if (!hasValidExt && !hasValidType) {
            alert('Please upload a valid TSV or CSV file.');
            return;
        }

        fileNameDisplay.textContent = file.name;
        
        const reader = new FileReader();
        reader.onload = function(e) {
            const content = e.target.result;
            parseDelimitedFile(content);
        };
        reader.readAsText(file);
    }

    function detectDelimiter(headerLine) {
        const tabCount = (headerLine.match(/\t/g) || []).length;
        const commaCount = (headerLine.match(/,/g) || []).length;
        return tabCount >= commaCount ? '\t' : ',';
    }

    function parseCSVLine(line, delimiter) {
        if (delimiter === '\t') return line.split('\t').map(v => v.trim());

        const fields = [];
        let current = '';
        let inQuotes = false;
        for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            if (inQuotes) {
                if (ch === '"') {
                    if (i + 1 < line.length && line[i + 1] === '"') {
                        current += '"';
                        i++;
                    } else {
                        inQuotes = false;
                    }
                } else {
                    current += ch;
                }
            } else if (ch === '"') {
                inQuotes = true;
            } else if (ch === delimiter) {
                fields.push(current.trim());
                current = '';
            } else {
                current += ch;
            }
        }
        fields.push(current.trim());
        return fields;
    }

    function parseDelimitedFile(content) {
        const lines = content.split('\n').filter(line => line.trim() !== '');
        if (lines.length < 2) {
            alert('File must have a header and at least one data row.');
            return;
        }

        const delimiter = detectDelimiter(lines[0]);
        const header = parseCSVLine(lines[0], delimiter);
        if (header.length < 2) {
            alert('File must have at least two columns.');
            return;
        }

        tsvHeaders = header;
        tsvRows = lines.slice(1).map(line => {
            const values = parseCSVLine(line, delimiter);
            while (values.length < header.length) {
                values.push('');
            }
            return values;
        });

        // Populate datalists for convenience
        geneColumnsList.innerHTML = '';
        phenotypeColumnsList.innerHTML = '';
        pvalueColumnsList.innerHTML = '';
        header.forEach(h => {
            const opt1 = document.createElement('option');
            opt1.value = h;
            geneColumnsList.appendChild(opt1);
            const opt2 = document.createElement('option');
            opt2.value = h;
            phenotypeColumnsList.appendChild(opt2);
            const opt3 = document.createElement('option');
            opt3.value = h;
            pvalueColumnsList.appendChild(opt3);
        });
        // Populate custom dropdown menus
        populateColumnsMenu(geneColumnsMenu, header, geneColumnName);
        populateColumnsMenu(phenotypeColumnsMenu, header, phenotypeColumnName);
        populateColumnsMenu(pvalueColumnsMenu, header, pvalueColumnName);

        // Default selection: first and second columns
        geneColumnName.value = header[0] || '';
        phenotypeColumnName.value = header[1] || '';
        pvalueColumnName.value = header[2] || header[0] || '';

        fileInfo.classList.remove('hidden');
        uploadArea.classList.add('hidden'); // Hide upload area after successful upload
        columnError.classList.add('hidden');
        updateBatchDataFromSelection();
    }

    function resolveColumnIndex(inputValue, headers) {
        const value = (inputValue || '').trim();
        if (!value) return -1;

        // If numeric, treat as 1-based index
        if (/^\d+$/.test(value)) {
            const idx = parseInt(value, 10) - 1;
            if (idx >= 0 && idx < headers.length) return idx;
        }

        // Try exact match (case-insensitive)
        const lower = value.toLowerCase();
        const foundIdx = headers.findIndex(h => h.toLowerCase() === lower);
        return foundIdx;
    }

    function updateBatchDataFromSelection() {
        if (!tsvHeaders.length) return;

        const geneIdx = resolveColumnIndex(geneColumnName.value, tsvHeaders);
        const phenoIdx = resolveColumnIndex(phenotypeColumnName.value, tsvHeaders);
        const pvalueIdx = resolveColumnIndex(pvalueColumnName.value, tsvHeaders);

        if (geneIdx < 0 || phenoIdx < 0 || pvalueIdx < 0) {
            columnError.textContent = 'Please enter valid column headers or indices (1-based) for gene, phenotype, and p-value.';
            columnError.classList.remove('hidden');
            runBatchBtn.classList.add('hidden');
            batchData = [];
            return;
        }

        columnError.classList.add('hidden');

        batchData = tsvRows.map(row => ({
            gene: row[geneIdx] || '',
            phenotype: row[phenoIdx] || '',
            pvalue: row[pvalueIdx] || ''
        })).filter(item => item.gene || item.phenotype);

        runBatchBtn.classList.remove('hidden');
    }

    geneColumnName.addEventListener('input', updateBatchDataFromSelection);
    phenotypeColumnName.addEventListener('input', updateBatchDataFromSelection);
    pvalueColumnName.addEventListener('input', updateBatchDataFromSelection);

    function populateColumnsMenu(menuEl, headers, targetInput) {
        menuEl.innerHTML = '';
        headers.forEach(h => {
            const li = document.createElement('li');
            li.textContent = h;
            li.addEventListener('click', () => {
                targetInput.value = h;
                menuEl.classList.add('hidden');
                updateBatchDataFromSelection();
            });
            menuEl.appendChild(li);
        });
    }

    function toggleMenu(menuEl) {
        const isOpen = !menuEl.classList.contains('hidden');
        document.querySelectorAll('.column-dropdown-menu').forEach(el => el.classList.add('hidden'));
        if (!isOpen) {
            menuEl.classList.remove('hidden');
        }
    }

    geneColumnsDropdown?.addEventListener('click', () => toggleMenu(geneColumnsMenu));
    phenotypeColumnsDropdown?.addEventListener('click', () => toggleMenu(phenotypeColumnsMenu));
    pvalueColumnsDropdown?.addEventListener('click', () => toggleMenu(pvalueColumnsMenu));
    runAoUBtn?.addEventListener('click', loadAoUPreset);
    runDuncanBtn?.addEventListener('click', loadDuncanPreset);

    // Close menus on outside click
    document.addEventListener('click', (e) => {
        const isMenu = e.target.closest('.column-picker');
        if (!isMenu) {
            document.querySelectorAll('.column-dropdown-menu').forEach(el => el.classList.add('hidden'));
        }
    });

    runBatchBtn.addEventListener('click', runBatchAnalysis);

    async function runBatchAnalysis() {
        // Guard: no rows
        if (!batchData || batchData.length === 0) {
            alert('No rows to process. Please check the selected columns and the TSV content.');
            return;
        }

        runBatchBtn.disabled = true;
        runBatchBtn.textContent = 'Loading cached results...';
        batchInitial?.classList.add('hidden');
        batchResultsLayout?.classList.remove('hidden');
        batchUploadTab?.classList.add('results-mode');
        bodyEl?.classList.add('batch-results-mode');
        batchProgress.classList.remove('hidden');
        batchResults.classList.remove('hidden');
        plotPanel?.classList.remove('hidden');
        plotPanel?.classList.add('plot-placeholder');
        if (litChart) { litChart.destroy(); litChart = null; }
        if (otChart) { otChart.destroy(); otChart = null; }
        if (bestChart) { bestChart.destroy(); bestChart = null; }
        clearCanvas('plot-literature');
        clearCanvas('plot-opentargets');
        clearCanvas('plot-best');
        fileInfo.classList.add('hidden');
        if (batchIntro) batchIntro.classList.add('hidden');
        resultsGrid.innerHTML = '';
        batchResultsData = [];
        matrixFilter = null;
        currentPage = 1;
        downloadResultsBtn.classList.add('hidden');
        progressBar.style.width = '0%';
        progressText.textContent = `0/${batchData.length} Processed`;
        timeEstimation.textContent = 'Loading cache...';

        const totalTasks = batchData.length;
        const startTime = Date.now();
        let missingIndices = new Set();

        // Step 1: Preload cached results
        try {
            const preloadResponse = await fetch('/api/novel/batch_preload', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    entries: batchData.map(item => ({
                        gene: item.gene,
                        phenotype: item.phenotype
                    })),
                    model: modelSelect.value,
                    temperature: parseFloat(temperatureInput.value),
                    max_primary: clampMaxArticles(maxPrimaryInput?.value, 30),
                    max_secondary: clampMaxArticles(maxSecondaryInput?.value, 20, 0)
                })
            });

            if (!preloadResponse.ok) {
                throw new Error('Failed to preload cached results');
            }

            const preloadData = await preloadResponse.json();
            const cachedResults = preloadData.cached_results || [];
            missingIndices = new Set(preloadData.missing_indices || []);

            // Load cached results into batchResultsData (no null placeholders)
            cachedResults.sort((a, b) => a.index - b.index);
            for (const cached of cachedResults) {
                const idx = cached.index;
                const result = cached.result;
                result.pvalue = batchData[idx].pvalue ?? '';
                batchResultsData.push(result);
            }

            // Update progress for cached items
            const cachedCount = cachedResults.length;
            if (cachedCount > 0) {
                progressBar.style.width = `${Math.max((cachedCount / totalTasks) * 100, 2)}%`;
                progressText.textContent = `${cachedCount}/${totalTasks} Processed (from cache)`;
                // Render immediately with cached data
                plotPanel?.classList.remove('plot-placeholder');
                renderBatchResults();
            }

            runBatchBtn.textContent = 'Analysis in Progress...';
            timeEstimation.textContent = 'Processing new entries...';

        } catch (error) {
            console.error('Preload error:', error);
            timeEstimation.textContent = 'Cache load failed, processing all...';
            // If preload fails, process all entries
            for (let i = 0; i < totalTasks; i++) {
                missingIndices.add(i);
            }
        }

        // Step 2: Process missing entries (parallel workers)
        const cachedCount = batchResultsData.length;
        let completedFromWorkers = 0;
        const missingQueue = Array.from(missingIndices);
        const concurrency = Math.max(1, navigator.hardwareConcurrency || 4);
        let activeWorkers = 0;
        let workerDone = false;
        let workerResolve;

        const updateProgressState = () => {
            const progress = ((cachedCount + completedFromWorkers) / totalTasks) * 100;
            const widthValue = progress > 0 ? Math.max(progress, 2) : 0;
            progressBar.style.width = `${widthValue}%`;
            progressText.textContent = `${cachedCount + completedFromWorkers}/${totalTasks} Processed`;

            const elapsed = Date.now() - startTime;
            const remainingTasks = totalTasks - cachedCount - completedFromWorkers;
            if (completedFromWorkers > 0 && remainingTasks > 0) {
                const avgTime = elapsed / completedFromWorkers;
                const remainingSeconds = Math.round((remainingTasks * avgTime) / 1000);
                timeEstimation.textContent = `Est. time remaining: ${remainingSeconds}s`;
            } else if (remainingTasks > 0) {
                timeEstimation.textContent = 'Est. time remaining: calculating...';
            } else {
                timeEstimation.textContent = 'Processing new entries...';
            }
        };

        async function processTask(idx) {
            const item = batchData[idx];
            const taskStartTime = Date.now();
            try {
                const result = await handleSearch(item.gene, item.phenotype);
                if (result) {
                    result.pvalue = item.pvalue ?? '';
                    batchResultsData.push(result);
                    plotPanel?.classList.remove('plot-placeholder');
                    renderBatchResults();
                }
            } catch (error) {
                console.error(`Batch task failed for ${item.gene}-${item.phenotype}:`, error);
            } finally {
                completedFromWorkers++;
            }
        }

        const tryFinishWorkers = () => {
            if (!workerDone && missingQueue.length === 0 && activeWorkers === 0) {
                workerDone = true;
                workerResolve();
            }
        };

        const startQueue = () => {
            while (activeWorkers < concurrency && missingQueue.length) {
                const idx = missingQueue.shift();
                activeWorkers++;
                processTask(idx)
                    .finally(() => {
                        activeWorkers--;
                        startQueue();
                        updateProgressState();
                        tryFinishWorkers();
                    });
            }
        };

        const workerCompletion = new Promise(resolve => {
            workerResolve = resolve;
            startQueue();
            tryFinishWorkers();
        });

        await workerCompletion;
        
        // Finalize UI
        runBatchBtn.disabled = false;
        runBatchBtn.textContent = 'Run Batch Analysis Again';
        timeEstimation.textContent = `Analysis complete in ${Math.round((Date.now() - startTime)/1000)}s`;
        if (batchResultsData.length > 0) {
            downloadResultsBtn.classList.remove('hidden');
        }
        batchProgress.classList.add('hidden');
    }

    const verdictPriority = {
        established: 3,
        existing: 2,
        hypothesized: 1,
        novel: 0
    };

    function normalizeVerdict(value) {
        const v = (value || '').trim().toLowerCase();
        if (v === '' || v === 'na' || v === 'n/a' || v === 'null' || v === 'none') {
            return 'novel'; // Treat NA-like values as Novel
        }
        if (verdictPriority.hasOwnProperty(v)) {
            return v;
        }
        return null;
    }

    function formatVerdict(value) {
        const v = normalizeVerdict(value) || 'novel';
        if (v === 'novel') return 'Not found';
        return v.charAt(0).toUpperCase() + v.slice(1);
    }

    function pickBestVerdict(primary, secondary) {
        const a = normalizeVerdict(primary);
        const b = normalizeVerdict(secondary);
        const va = (a !== null && a !== undefined) ? verdictPriority[a] : -1;
        const vb = (b !== null && b !== undefined) ? verdictPriority[b] : -1;
        const best = (vb > va) ? (b || 'novel') : (a || 'novel');
        return best || 'novel';
    }

    function createResultCard(data) {
        const card = document.createElement('div');
        card.className = 'result-card';

        if (data.error) {
            card.innerHTML = `
                <h4>${data.gene_name || 'N/A'} – ${data.phenotype || 'N/A'}</h4>
                <div class="verdict-container-small">
                    <span class="verdict-badge-small verdict-error">Error</span>
                </div>
                <p class="error-text">${data.error}</p>
            `;
        } else {
            const bestVerdict = pickBestVerdict(data.verdict, data.open_targets_verdict); // raw key
            const normalizedVerdict = normalizeVerdict(bestVerdict);
            const displayVerdict = formatVerdict(bestVerdict);
            card.innerHTML = `
                <h4>${data.gene_name} – ${data.phenotype}</h4>
                <div class="verdict-container-small">
                    <span class="verdict-badge-small verdict-${normalizedVerdict}">${displayVerdict}</span>
                </div>
            `;
            card.addEventListener('click', () => {
                displayResults(data);
            });
        }
        resultsGrid.appendChild(card);
    }

    function getVisibleResults() {
        if (!matrixFilter) return batchResultsData;
        const { lit, ot } = matrixFilter;
        return batchResultsData.filter(item => {
            const litVerdict = normalizeVerdict(item.verdict) ?? 'novel';
            const otVerdict = normalizeVerdict(item.open_targets_verdict) ?? 'novel';
            return litVerdict === lit && otVerdict === ot;
        });
    }

    function renderMatrixFilterChip() {
        if (!matrixFilterChip) return;
        matrixFilterChip.innerHTML = '';
        if (!matrixFilter) {
            matrixFilterChip.classList.add('hidden');
            return;
        }

        const chip = document.createElement('div');
        chip.className = 'matrix-filter-pill';
        chip.style.display = 'inline-flex';
        chip.style.alignItems = 'center';
        chip.style.gap = '8px';
        chip.style.padding = '6px 10px';
        chip.style.background = '#e0f2fe';
        chip.style.border = '1px solid #bae6fd';
        chip.style.borderRadius = '999px';
        chip.style.color = '#0f172a';
        chip.style.fontSize = '13px';
        chip.style.margin = '0 0 12px 0';

        const label = document.createElement('span');
        label.textContent = `Filter: OT=${formatVerdict(matrixFilter.ot)} • Lit=${formatVerdict(matrixFilter.lit)}`;
        const close = document.createElement('button');
        close.type = 'button';
        close.textContent = '×';
        close.style.border = 'none';
        close.style.background = 'transparent';
        close.style.cursor = 'pointer';
        close.style.fontSize = '14px';
        close.style.lineHeight = '1';
        close.style.color = '#0f172a';
        close.addEventListener('click', () => {
            matrixFilter = null;
            currentPage = 1;
            renderMatrixFilterChip();
            renderBatchResults();
            renderConfusionMatrix(); // refresh matrix visual state
        });

        chip.appendChild(label);
        chip.appendChild(close);
        matrixFilterChip.appendChild(chip);
        matrixFilterChip.classList.remove('hidden');
    }

    function renderBatchResults() {
        resultsGrid.innerHTML = '';
        const visibleResults = getVisibleResults();
        const total = visibleResults.length;
        const totalPages = Math.max(1, Math.ceil(total / pageSize));
        currentPage = Math.min(Math.max(currentPage, 1), totalPages);
        const start = (currentPage - 1) * pageSize;
        const end = start + pageSize;
        const pageItems = visibleResults.slice(start, end);

        if (!pageItems.length) {
            const empty = document.createElement('div');
            empty.className = 'empty-filter-state';
            empty.textContent = matrixFilter
                ? 'Aucun résultat pour ce filtre.'
                : 'Aucun résultat.';
            empty.style.padding = '12px 0';
            resultsGrid.appendChild(empty);
        } else {
            pageItems.forEach(createResultCard);
        }

        renderBatchPlot();
        renderMatrixFilterChip();

        if (total <= pageSize) {
            paginationContainer?.classList.add('hidden');
            return;
        }

        paginationContainer?.classList.remove('hidden');
        pageInfo.textContent = `Page ${currentPage} / ${totalPages}`;

        // Build page number buttons with ellipsis for large page counts
        pageButtons.innerHTML = '';
        const addButton = (label, page = null, isActive = false, disabled = false) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.textContent = label;
            if (isActive) btn.classList.add('active');
            if (disabled || page === null) btn.disabled = true;
            if (page !== null) {
                btn.addEventListener('click', () => {
                    currentPage = page;
                    renderBatchResults();
                });
            }
            pageButtons.appendChild(btn);
        };

        if (totalPages <= 8) {
            for (let i = 1; i <= totalPages; i++) {
                addButton(i, i, i === currentPage);
            }
        } else {
            // Always show first two pages
            addButton(1, 1, currentPage === 1);
            addButton(2, 2, currentPage === 2);

            // Ellipsis after first block if needed
            if (currentPage > 4) {
                addButton('...', null, false, true);
            }

            // Middle window around current page
            const startMid = Math.max(3, currentPage - 1);
            const endMid = Math.min(totalPages - 2, currentPage + 1);
            for (let i = startMid; i <= endMid; i++) {
                addButton(i, i, i === currentPage);
            }

            // Ellipsis before last block if needed
            if (currentPage < totalPages - 3) {
                addButton('...', null, false, true);
            }

            // Always show last two pages
            addButton(totalPages - 1, totalPages - 1, currentPage === totalPages - 1);
            addButton(totalPages, totalPages, currentPage === totalPages);
        }

        prevBtn.disabled = currentPage <= 1;
        nextBtn.disabled = currentPage >= totalPages;
    }

    prevBtn?.addEventListener('click', () => {
        currentPage = Math.max(1, currentPage - 1);
        renderBatchResults();
    });

    nextBtn?.addEventListener('click', () => {
        const totalPages = Math.max(1, Math.ceil(batchResultsData.length / pageSize));
        currentPage = Math.min(totalPages, currentPage + 1);
        renderBatchResults();
    });

    pvaluePlotToggle?.addEventListener('click', () => {
        pvaluePlotType = pvaluePlotType === 'scatter' ? 'violin' : 'scatter';
        setPvalueModeLabel();
        renderPvaluePlot();
    });

    const verdictOrder = ['novel', 'hypothesized', 'existing', 'established'];
    const verdictOrderDisplay = verdictOrder.map(formatVerdict);
    const verdictColors = {
        // Professional, slightly muted tones aligned with UI palette
        novel: '#b91c1c',          // deep red
        hypothesized: '#b45309',   // warm amber
        existing: '#1d4ed8',       // strong blue
        established: '#15803d'     // rich green
    };

    let matrixFilter = null; // { lit: 'novel', ot: 'established' } or null
    let litChart = null;
    let otChart = null;
    let bestChart = null;
    let pvalueScatter = null;
    let matrixClickHandler = null;

    function clearCanvas(canvasId) {
        const canvas = document.getElementById(canvasId);
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (ctx) {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
        }
    }

    function computeConfusionMatrix(data) {
        const order = verdictOrder;
        const matrix = Array.from({ length: order.length }, () => Array(order.length).fill(0));
        data.forEach(item => {
            const lit = normalizeVerdict(item.verdict);
            const ot = normalizeVerdict(item.open_targets_verdict);
            const i = order.indexOf(lit ?? 'novel');
            const j = order.indexOf(ot ?? 'novel');
            const ii = i === -1 ? 0 : i;
            const jj = j === -1 ? 0 : j;
            matrix[ii][jj] += 1;
        });
        return matrix;
    }

    function renderConfusionMatrix() {
        const container = document.getElementById('confusion-matrix');
        if (!container) return;

        if (!batchResultsData.length) {
            container.innerHTML = '';
            return;
        }

        const matrix = computeConfusionMatrix(batchResultsData);
        const labels = verdictOrderDisplay;
        const maxCount = Math.max(...matrix.flat(), 1);

        // Prepare annotations for cell text
        const annotations = [];
        for (let i = 0; i < 4; i++) {
            for (let j = 0; j < 4; j++) {
                const count = matrix[i][j];
                // Darker cells get white text, lighter cells get dark text
                const textColor = count > maxCount * 0.5 ? '#ffffff' : '#1e293b';
                annotations.push({
                    x: labels[j],
                    y: labels[i],
                    text: `<b>${count}</b>`,
                    showarrow: false,
                    font: { 
                        color: textColor, 
                        size: 15,
                        family: 'Inter, system-ui, sans-serif'
                    }
                });
            }
        }

        const data = [{
            z: matrix,
            x: labels,
            y: labels,
            type: 'heatmap',
            colorscale: [
                [0, '#f0f9ff'],      // très clair pour 0
                [0.25, '#bfdbfe'],   // clair
                [0.5, '#60a5fa'],    // moyen
                [0.75, '#2563eb'],   // foncé
                [1, '#1e40af']       // très foncé pour max
            ],
            showscale: false,
            hovertemplate: '<b>Literature:</b> %{y}<br><b>Open Targets:</b> %{x}<br><b>Count:</b> %{z}<extra></extra>'
        }];

        const layout = {
            xaxis: { 
                title: {
                    text: '<b>Open Targets</b>',
                    font: { size: 12, color: '#1f2937', family: 'Inter, sans-serif' },
                    standoff: 12
                },
                side: 'bottom', 
                tickfont: { size: 11, color: '#374151', weight: 'bold' },
                tickangle: -35
            },
            yaxis: { 
                title: {
                    text: '<b>Literature</b>',
                    font: { size: 12, color: '#1f2937', family: 'Inter, sans-serif' },
                    standoff: 18
                },
                tickfont: { size: 11, color: '#374151', weight: 'bold' }
            },
            margin: { l: 100, r: 20, t: 28, b: 70 },
            width: 320,
            height: 320,
            annotations: annotations,
            paper_bgcolor: 'rgba(0,0,0,0)',
            plot_bgcolor: 'rgba(0,0,0,0)',
            font: { family: 'Inter, system-ui, sans-serif' }
        };

        // Clean previous plot to avoid residual state errors (purge removes all handlers)
        if (window.Plotly && Plotly.purge) {
            Plotly.purge(container);
        }
        
        Plotly.newPlot(container, data, layout, { 
            displayModeBar: false, 
            responsive: false 
        });

        // Bind click handler for filtering (purge already removed old handlers)
        matrixClickHandler = (event) => {
            const pt = event.points?.[0];
            if (!pt) return;
            const otLabel = normalizeVerdict((pt.x || '').toString());
            const litLabel = normalizeVerdict((pt.y || '').toString());
            matrixFilter = { ot: otLabel || 'novel', lit: litLabel || 'novel' };
            currentPage = 1;
            renderMatrixFilterChip();
            renderBatchResults();
        };
        container.on('plotly_click', matrixClickHandler);
    }

    function buildPvaluePoints() {
        const scoreMap = { novel: 1, hypothesized: 2, existing: 3, established: 4 };
        return batchResultsData.map(item => {
            const raw = item.pvalue;
            const pv = Number(raw);
            if (!raw || Number.isNaN(pv) || pv <= 0) return null;
            const best = pickBestVerdict(item.verdict, item.open_targets_verdict);
            const bestNorm = normalizeVerdict(best) || 'novel';
            const score = scoreMap[bestNorm] || 1;
            return {
                x: -Math.log10(pv),
                y: score,
                yLabel: bestNorm,
                text: `${item.gene_name || item.gene || 'N/A'} – ${item.phenotype || 'N/A'}`,
                verdict: bestNorm
            };
        }).filter(Boolean);
    }

    function renderPvaluePlot() {
        const container = document.getElementById('pvalue-scatter');
        if (!container) return;

        const points = buildPvaluePoints();
        if (!points.length) {
            container.innerHTML = '<div style="color:#4b5563;font-size:0.9rem;">No valid p-values.</div>';
            return;
        }

        if (pvaluePlotType === 'violin') {
            const order = verdictOrder;
            const orderDisplay = order.map(formatVerdict);
            const traces = order.map(label => {
                const displayLabel = formatVerdict(label);
                const subset = points.filter(p => p.yLabel === label);
                if (!subset.length) return null;
                return {
                    type: 'violin',
                    name: displayLabel,
                    orientation: 'h',
                    x: subset.map(p => p.x),
                    y: subset.map(() => displayLabel),
                    marker: {
                        color: verdictColors[label] || '#6b7280',
                        size: 4,
                        line: { width: 0.5, color: '#e5e7eb' }
                    },
                    spanmode: 'hard',
                    side: 'both',
                    points: 'all',
                    pointpos: 0,
                    jitter: 0.25,
                    hovertemplate: '<b>%{text}</b><br>-log10(p): %{x:.2f}<extra></extra>',
                    text: subset.map(p => p.text),
                };
            }).filter(Boolean);

            const layout = {
                xaxis: {
                    title: { text: '<b>-log10(p-value)</b>', font: { size: 12, color: '#1f2937' } },
                    tickfont: { size: 11, color: '#374151' }
                },
                yaxis: {
                    title: { text: '<b>Verdict</b>', font: { size: 12, color: '#1f2937' }, standoff: 18 },
                    tickfont: { size: 11, color: '#374151' },
                    categoryorder: 'array',
                    categoryarray: orderDisplay
                },
                margin: { l: 110, r: 20, t: 20, b: 60 },
                height: 360,
                paper_bgcolor: 'rgba(0,0,0,0)',
                plot_bgcolor: 'rgba(0,0,0,0)',
                font: { family: 'Inter, system-ui, sans-serif' },
                showlegend: false
            };

            Plotly.newPlot(container, traces, layout, { displayModeBar: false, responsive: false });
            return;
        }

        // Default scatter
        const data = [{
            x: points.map(p => p.x),
            y: points.map(p => p.y),
            text: points.map(p => p.text),
            mode: 'markers',
            type: 'scatter',
            marker: {
                size: 9,
                color: points.map(p => verdictColors[p.verdict] || '#6b7280'),
                line: { width: 1, color: '#e5e7eb' }
            },
            hovertemplate: '<b>%{text}</b><br>-log10(p): %{x:.2f}<br>Score: %{y}<extra></extra>'
        }];

        const layout = {
            xaxis: {
                title: { text: '<b>-log10(p-value)</b>', font: { size: 12, color: '#1f2937' } },
                tickfont: { size: 11, color: '#374151' }
            },
            yaxis: {
                title: {
                    text: '<b>Verdict Score</b>',
                    font: { size: 12, color: '#1f2937' },
                    standoff: 16
                },
                automargin: true,
                tickfont: { size: 11, color: '#374151' },
                tickmode: 'array',
                tickvals: [1, 2, 3, 4],
                ticktext: verdictOrder.map(formatVerdict),
                range: [0.5, 4.5]
            },
            margin: { l: 90, r: 20, t: 20, b: 60 },
            height: 340,
            paper_bgcolor: 'rgba(0,0,0,0)',
            plot_bgcolor: 'rgba(0,0,0,0)',
            font: { family: 'Inter, system-ui, sans-serif' }
        };

        Plotly.newPlot(container, data, layout, { displayModeBar: false, responsive: false });
    }

    function countVerdicts(arr, keySelector) {
        const counts = { novel: 0, hypothesized: 0, existing: 0, established: 0 };
        arr.forEach(item => {
            const norm = normalizeVerdict(keySelector(item));
            if (norm && counts.hasOwnProperty(norm)) {
                counts[norm] += 1;
            } else {
                counts.novel += 1; // Fallback for any unknown/NA value
            }
        });
        return counts;
    }

    function createBarChart(canvasId, counts) {
        const canvas = document.getElementById(canvasId);
        if (!canvas) return null;
        const ctx = canvas.getContext('2d');
        
        const labels = verdictOrderDisplay;
        const data = verdictOrder.map(v => counts[v] || 0);
        const colors = verdictOrder.map(v => verdictColors[v]);

        return new Chart(ctx, {
            type: 'bar',
            data: {
                labels: labels,
                datasets: [{
                    label: 'Count',
                    data: data,
                    backgroundColor: colors,
                    borderColor: colors,
                    borderWidth: 1
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                plugins: {
                    legend: {
                        display: false
                    },
                    tooltip: {
                        enabled: true,
                        callbacks: {
                            label: function(context) {
                                return context.parsed.y + ' associations';
                            }
                        }
                    }
                },
                scales: {
                    y: {
                        beginAtZero: true,
                        ticks: {
                            stepSize: 1,
                            precision: 0
                        },
                        grid: {
                            color: '#e5e7eb'
                        }
                    },
                    x: {
                        grid: {
                            display: false
                        }
                    }
                }
            }
        });
    }

    function renderBatchPlot() {
        if (!batchResultsData.length) {
            // Keep space on the left but hide plot content
            plotPanel?.classList.remove('hidden');
            plotPanel?.classList.add('plot-placeholder');

            if (litChart) { litChart.destroy(); litChart = null; }
            if (otChart) { otChart.destroy(); otChart = null; }
            if (bestChart) { bestChart.destroy(); bestChart = null; }
            clearCanvas('plot-literature');
            clearCanvas('plot-opentargets');
            clearCanvas('plot-best');
            const confusionContainer = document.getElementById('confusion-matrix');
            if (confusionContainer) confusionContainer.innerHTML = '';
            const scatterContainer = document.getElementById('pvalue-scatter');
            if (scatterContainer) scatterContainer.innerHTML = '';
            return;
        }

        plotPanel?.classList.remove('hidden');
        plotPanel?.classList.remove('plot-placeholder');
        
        const litCounts = countVerdicts(batchResultsData, item => item.verdict);
        const otCounts = countVerdicts(batchResultsData, item => item.open_targets_verdict);
        const bestCounts = countVerdicts(batchResultsData, item => pickBestVerdict(item.verdict, item.open_targets_verdict));

        // Destroy existing charts
        if (litChart) litChart.destroy();
        if (otChart) otChart.destroy();
        if (bestChart) bestChart.destroy();

        // Create new charts
        litChart = createBarChart('plot-literature', litCounts);
        otChart = createBarChart('plot-opentargets', otCounts);
        bestChart = createBarChart('plot-best', bestCounts);
        renderConfusionMatrix();
        setPvalueModeLabel();
        renderPvaluePlot();
    }
    
    downloadResultsBtn.addEventListener('click', downloadTSV);

    function downloadTSV() {
        const headers = ['gene', 'phenotype', 'verdict_literature', 'verdict_open_targets', 'verdict_max', 'justification', 'citations'];
        const rows = batchResultsData.map(res => {
            const pmids = (res.cited_articles || []).map(a => a.pmid).join(',');
            const verdictLit = formatVerdict(res.verdict || '');
            const verdictOT = formatVerdict(res.open_targets_verdict || '');
            const verdictMax = formatVerdict(pickBestVerdict(res.verdict || '', res.open_targets_verdict || ''));
            return [
                res.gene_name,
                res.phenotype,
                verdictLit,
                verdictOT,
                verdictMax,
                `"${(res.justification || '').replace(/"/g, '""')}"`, // Escape quotes
                pmids
            ].join('\t');
        });

        const tsvContent = [headers.join('\t'), ...rows].join('\n');
        const blob = new Blob([tsvContent], { type: 'text/tab-separated-values;charset=utf-8;' });
        const link = document.createElement('a');
        const url = URL.createObjectURL(blob);
        link.setAttribute('href', url);
        link.setAttribute('download', 'novelty_analysis_results.tsv');
        link.style.visibility = 'hidden';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    }
});

