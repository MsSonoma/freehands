"use client";

import { useState, useEffect } from 'react';
import { 
	loadPhaseTimersForLearner,
	PHASE_DISPLAY_NAMES,
	TIMER_TYPE_EMOJI,
	TIMER_TYPE_NAMES,
	getDefaultPhaseTimers
} from '@/app/session/utils/phaseTimerDefaults';
import { InlineExplainer } from '@/components/FacilitatorHelp';
import WebbTimerSettings from './WebbTimerSettings';
import { ACTIVE_LESSON_TIMER_COPY, NEXT_LESSON_SETTINGS_COPY, UPCOMING_REVIEW_SETTINGS_COPY } from '@/app/lib/learnerSettingsApplication.mjs';
import WorkTimerStyleSettings from './WorkTimerStyleSettings';

const GRADES = ['K', ...Array.from({length: 12}, (_, i) => String(i + 1))];
const TARGETS = Array.from({length: 18}, (_, i) => String(i + 3)); // 3-20
const HUMOR_LEVELS = ['calm', 'funny', 'hilarious'];
const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

const DEFAULT_SLATE_SETTINGS = {
	scoreGoal: 10,
	correctPts: 1,
	wrongPts: 1,
	timeoutPts: 0,
	timeoutOffset: 0,
	questionSecs: 15,
};

const SLATE_SETTINGS_CONFIG = [
	{ label: 'Score Goal', key: 'scoreGoal', min: 3, max: 30, unit: 'pts' },
	{ label: 'Correct Answer', key: 'correctPts', min: 1, max: 5, unit: 'pts' },
	{ label: 'Wrong Answer', key: 'wrongPts', min: 0, max: 5, unit: 'pts' },
	{ label: 'Timeout Penalty', key: 'timeoutPts', min: 0, max: 5, unit: 'pts' },
	{ label: 'Time per Question', key: 'questionSecs', min: 5, max: 120, unit: 's' },
];

const normalizeHumorLevel = (value) => {
	if (typeof value !== 'string') return 'calm';
	const v = value.trim().toLowerCase();
	return HUMOR_LEVELS.includes(v) ? v : 'calm';
};

export default function LearnerEditOverlay({ isOpen, learner, onClose, onSave, onDelete, onPatch, zIndex: zIndexProp = 1000, visibleTabs = null, openedFromLesson = false }) {
	const [activeTab, setActiveTab] = useState(learner?.initialTab || 'basic'); // 'basic' | 'targets' | 'ai-features' | 'timers' | 'reviews'
	
	// Form state
	const [name, setName] = useState('');
	const [grade, setGrade] = useState('K');
	const [humorLevel, setHumorLevel] = useState('calm');
	const [comprehension, setComprehension] = useState('5');
	const [exercise, setExercise] = useState('10');
	const [worksheet, setWorksheet] = useState('15');
	const [test, setTest] = useState('10');
	const [goldenKeys, setGoldenKeys] = useState('0');
	const [askDisabled, setAskDisabled] = useState(false);
	const [poemDisabled, setPoemDisabled] = useState(false);
	const [storyDisabled, setStoryDisabled] = useState(false);
	const [fillInFunDisabled, setFillInFunDisabled] = useState(false);
	const [ttsUnskippable, setTtsUnskippable] = useState(false);
	const [goldenKeysEnabled, setGoldenKeysEnabled] = useState(true);
	const [playComprehensionEnabled, setPlayComprehensionEnabled] = useState(true);
	const [playExerciseEnabled, setPlayExerciseEnabled] = useState(true);
	const [playWorksheetEnabled, setPlayWorksheetEnabled] = useState(true);
	const [playTestEnabled, setPlayTestEnabled] = useState(true);
	const [playTimersEnabled, setPlayTimersEnabled] = useState(true);
	const [playDependentOnWork, setPlayDependentOnWork] = useState(false);
	const [savingPlayTimersEnabled, setSavingPlayTimersEnabled] = useState(false);
	const [savingPlayDependentOnWork, setSavingPlayDependentOnWork] = useState(false);
	const [showDependentTooltip, setShowDependentTooltip] = useState(false);
	const [phaseTimers, setPhaseTimers] = useState(getDefaultPhaseTimers());
	const [sonomaWorkTimerSettings, setSonomaWorkTimerSettings] = useState({ style: 'countdown', stallAllowance: '2', reminderIntervalMin: '2' });
	const [sonomaPaperWritingMinutes, setSonomaPaperWritingMinutes] = useState('2');
	const [webbTimerSettings, setWebbTimerSettings] = useState({
		style: 'countup',
		stallAllowance: '2',
		researchWorkMin: '30',
		writingWorkMin: '45',
		responsePacingEnabled: true,
		reminderIntervalMin: '2',
		playTimesEnabled: true,
		playTimeMin: '5',
		researchMidpointEnabled: true,
		transitionEnabled: true,
		writingMidpointEnabled: true,
	});
	const [hoveredTooltip, setHoveredTooltip] = useState(null);
	const [clickedTooltip, setClickedTooltip] = useState(null);
	const [showHelp, setShowHelp] = useState(false);
	const [autoAdvancePhases, setAutoAdvancePhases] = useState(true);
	const [savingGoldenKeysToggle, setSavingGoldenKeysToggle] = useState(false);
	const [savingPlayPortions, setSavingPlayPortions] = useState(false);
	// Mr. Slate drill settings
	const [slateSettings, setSlateSettings] = useState(DEFAULT_SLATE_SETTINGS);
	const [dailyFollowUpsEnabled, setDailyFollowUpsEnabled] = useState(false);
	const [weeklyReviewsEnabled, setWeeklyReviewsEnabled] = useState(false);
	const [weeklyReviewDay, setWeeklyReviewDay] = useState('friday');
	const [savingFollowUps, setSavingFollowUps] = useState(false);
	const [followUpError, setFollowUpError] = useState('');
	
	const [saving, setSaving] = useState(false);

	// Initialize form when overlay opens or learner identity changes.
	// IMPORTANT: Parent passes a freshly cloned `learner` object each render, so
	// depending on the whole object will reset local form state (including toggles)
	// and can cause optimistic UI (like Golden Keys Off) to snap back.
	useEffect(() => {
		if (!isOpen) return;
		if (!learner) return;
		
		setActiveTab(learner.initialTab || 'basic');
		setName(learner.name || '');
		setGrade(learner.grade || 'K');
		setHumorLevel(normalizeHumorLevel(learner.humor_level));
		setComprehension(String(learner.targets?.comprehension ?? learner.comprehension ?? ''));
		setExercise(String(learner.targets?.exercise ?? learner.exercise ?? ''));
		setWorksheet(String(learner.targets?.worksheet ?? learner.worksheet ?? ''));
		setTest(String(learner.targets?.test ?? learner.test ?? ''));
		setGoldenKeys(String(learner.golden_keys ?? 0));
		setAskDisabled(!!learner.ask_disabled);
		setPoemDisabled(!!learner.poem_disabled);
		setStoryDisabled(!!learner.story_disabled);
		setFillInFunDisabled(!!learner.fill_in_fun_disabled);
		setTtsUnskippable(learner.tts_unskippable === true);
		setGoldenKeysEnabled(learner.golden_keys_enabled !== false);
		setPlayComprehensionEnabled(learner.play_comprehension_enabled !== false);
		setPlayExerciseEnabled(learner.play_exercise_enabled !== false);
		setPlayWorksheetEnabled(learner.play_worksheet_enabled !== false);
		setPlayTestEnabled(learner.play_test_enabled !== false);
		setPlayTimersEnabled(learner.play_timers_enabled !== false);
		setPlayDependentOnWork(learner.play_dependent_on_work === true);
		setPhaseTimers({ ...getDefaultPhaseTimers(), ...loadPhaseTimersForLearner(learner) });
		setSonomaPaperWritingMinutes(String(learner.sonoma_paper_writing_min ?? 2));
		setSonomaWorkTimerSettings({
			style: learner.sonoma_work_timer_style === 'countup' ? 'countup' : 'countdown',
			stallAllowance: String(learner.sonoma_stall_allowance ?? 2),
			reminderIntervalMin: String(learner.sonoma_response_reminder_interval_min ?? 2),
		});
		setWebbTimerSettings({
			style: learner.webb_work_timer_style === 'countdown' ? 'countdown' : 'countup',
			stallAllowance: String(learner.webb_stall_allowance ?? 2),
			researchWorkMin: String(learner.webb_research_work_min ?? 30),
			writingWorkMin: String(learner.webb_writing_work_min ?? 45),
			responsePacingEnabled: learner.webb_response_pacing_enabled !== false,
			reminderIntervalMin: String(learner.webb_response_reminder_interval_min ?? 2),
			playTimesEnabled: learner.webb_play_times_enabled !== false,
			playTimeMin: String(learner.webb_play_time_min ?? 5),
			researchMidpointEnabled: learner.webb_play_research_midpoint_enabled !== false,
			transitionEnabled: learner.webb_play_transition_enabled !== false,
			writingMidpointEnabled: learner.webb_play_writing_midpoint_enabled !== false,
		});
		setAutoAdvancePhases(learner.auto_advance_phases !== false); // Default true if not set
		setSlateSettings({ ...DEFAULT_SLATE_SETTINGS, ...(learner.slate_settings || {}) });
		setDailyFollowUpsEnabled(learner.daily_followups_enabled === true);
		setWeeklyReviewsEnabled(learner.weekly_reviews_enabled === true);
		setWeeklyReviewDay(WEEKDAYS.includes(learner.weekly_review_day) ? learner.weekly_review_day : 'friday');
		setFollowUpError('');
	}, [isOpen, learner?.id, learner?.initialTab]);

	const handleTimerChange = (phase, type, value) => {
		const key = `${phase}_${type}_min`;
		setPhaseTimers(prev => ({ ...prev, [key]: value }));
	};

	const handleGoldenKeyChange = (value) => {
		setPhaseTimers(prev => ({ ...prev, golden_key_bonus_min: value }));
	};

	const handleTooltipHover = (key, isEntering) => {
		if (!clickedTooltip) {
			setHoveredTooltip(isEntering ? key : null);
		}
	};

	const handleTooltipClick = (key) => {
		if (clickedTooltip === key) {
			setClickedTooltip(null);
			setHoveredTooltip(null);
		} else {
			setClickedTooltip(key);
			setHoveredTooltip(null);
		}
	};

	const showTooltip = (key) => hoveredTooltip === key || clickedTooltip === key;

	const ALL_TABS = [
		{ id: 'basic', label: '👤 Basic' },
		{ id: 'targets', label: '🎯 Questions per Phase' },
		{ id: 'ai-features', label: '🤖 AI Features' },
		{ id: 'timers', label: '⏱️ Timers' },
		{ id: 'reviews', label: 'Review Settings' },
	];
	const tabsToShow = visibleTabs
		? ALL_TABS.filter(t => visibleTabs.includes(t.id))
		: ALL_TABS;

	const handleSave = async () => {
		setSaving(true);
		try {
			await onSave({
				name,
				grade,
				humor_level: humorLevel,
				targets: {
					comprehension: Number(comprehension),
					exercise: Number(exercise),
					worksheet: Number(worksheet),
					test: Number(test)
				},
				golden_keys: Number(goldenKeys),
				golden_keys_enabled: goldenKeysEnabled,
				play_comprehension_enabled: playComprehensionEnabled,
				play_exercise_enabled: playExerciseEnabled,
				play_worksheet_enabled: playWorksheetEnabled,
				play_test_enabled: playTestEnabled,
				play_timers_enabled: playTimersEnabled,
				play_dependent_on_work: playDependentOnWork,
				ask_disabled: askDisabled,
				poem_disabled: poemDisabled,
				story_disabled: storyDisabled,
				fill_in_fun_disabled: fillInFunDisabled,
				tts_unskippable: ttsUnskippable,
				auto_advance_phases: autoAdvancePhases,
				slate_settings: slateSettings,
				...phaseTimers,
				sonoma_work_timer_style: sonomaWorkTimerSettings.style === 'countup' ? 'countup' : 'countdown',
				sonoma_stall_allowance: Math.max(0, Math.min(99, Number(sonomaWorkTimerSettings.stallAllowance || 0))),
				sonoma_response_reminder_interval_min: Math.max(1, Math.min(30, Number(sonomaWorkTimerSettings.reminderIntervalMin || 2))),
				sonoma_paper_writing_min: Math.max(0, Math.min(30, Math.round(Number(sonomaPaperWritingMinutes) || 0))),
				webb_work_timer_style: webbTimerSettings.style === 'countdown' ? 'countdown' : 'countup',
				webb_stall_allowance: Math.max(0, Math.min(99, Number(webbTimerSettings.stallAllowance || 0))),
				webb_research_work_min: Math.max(1, Math.min(240, Number(webbTimerSettings.researchWorkMin || 30))),
				webb_writing_work_min: Math.max(1, Math.min(240, Number(webbTimerSettings.writingWorkMin || 45))),
				webb_response_pacing_enabled: webbTimerSettings.responsePacingEnabled !== false,
				webb_response_reminder_interval_min: Math.max(1, Math.min(30, Number(webbTimerSettings.reminderIntervalMin || 2))),
				webb_play_times_enabled: webbTimerSettings.playTimesEnabled !== false,
				webb_play_time_min: Math.max(1, Math.min(60, Number(webbTimerSettings.playTimeMin || 5))),
				webb_play_research_midpoint_enabled: webbTimerSettings.researchMidpointEnabled !== false,
				webb_play_transition_enabled: webbTimerSettings.transitionEnabled !== false,
				webb_play_writing_midpoint_enabled: webbTimerSettings.writingMidpointEnabled !== false,
			});
			onClose();
		} catch (error) {
			alert(error?.message || 'Failed to save changes');
		} finally {
			setSaving(false);
		}
	};

	const patchFollowUps = async (patch, rollback = {}) => {
		if (typeof onPatch !== 'function' || !learner?.id) return;
		setSavingFollowUps(true);
		setFollowUpError('');
		try {
			await onPatch(patch);
		} catch (err) {
			if (rollback.daily_followups_enabled !== undefined) setDailyFollowUpsEnabled(rollback.daily_followups_enabled);
			if (rollback.weekly_reviews_enabled !== undefined) setWeeklyReviewsEnabled(rollback.weekly_reviews_enabled);
			if (rollback.weekly_review_day !== undefined) setWeeklyReviewDay(rollback.weekly_review_day);
			setFollowUpError(err?.message || 'Failed to update Review Settings');
		} finally {
			setSavingFollowUps(false);
		}
	};

	const patchDailyFollowUps = (next) => {
		const previous = dailyFollowUpsEnabled;
		setDailyFollowUpsEnabled(next);
		patchFollowUps({ daily_followups_enabled: next }, { daily_followups_enabled: previous });
	};

	const patchWeeklyReviews = (next) => {
		const previous = weeklyReviewsEnabled;
		setWeeklyReviewsEnabled(next);
		patchFollowUps({ weekly_reviews_enabled: next }, { weekly_reviews_enabled: previous });
	};

	const patchWeeklyReviewDay = (next) => {
		const previous = weeklyReviewDay;
		setWeeklyReviewDay(next);
		patchFollowUps({ weekly_review_day: next }, { weekly_review_day: previous });
	};

	const handleTogglePlayTimersEnabled = async () => {
		const next = !playTimersEnabled;
		setPlayTimersEnabled(next);
		if (typeof onPatch !== 'function' || !learner?.id) return;
		setSavingPlayTimersEnabled(true);
		try {
			await onPatch({ play_timers_enabled: next });
		} catch (err) {
			setPlayTimersEnabled(!next);
			alert(err?.message || 'Failed to update Play Timers setting');
		} finally {
			setSavingPlayTimersEnabled(false);
		}
	};

	const handleTogglePlayDependentOnWork = async () => {
		const next = !playDependentOnWork;
		setPlayDependentOnWork(next);
		if (typeof onPatch !== 'function' || !learner?.id) return;
		setSavingPlayDependentOnWork(true);
		try {
			await onPatch({ play_dependent_on_work: next });
		} catch (err) {
			setPlayDependentOnWork(!next);
			alert(err?.message || 'Failed to update Play Dependent on Work setting');
		} finally {
			setSavingPlayDependentOnWork(false);
		}
	};

	const handleTogglePlayPortion = async (key, next) => {
		// Optimistic UI
		const setMap = {
			play_comprehension_enabled: setPlayComprehensionEnabled,
			play_exercise_enabled: setPlayExerciseEnabled,
			play_worksheet_enabled: setPlayWorksheetEnabled,
			play_test_enabled: setPlayTestEnabled,
		};
		const setFn = setMap[key];
		if (typeof setFn === 'function') setFn(next);

		// Immediate, per-learner update (no local fallback).
		if (typeof onPatch !== 'function' || !learner?.id) return;
		setSavingPlayPortions(true);
		try {
			await onPatch({ [key]: next });
		} catch (err) {
			// Revert
			if (typeof setFn === 'function') setFn(!next);
			alert(err?.message || 'Failed to update Play Portion setting');
		} finally {
			setSavingPlayPortions(false);
		}
	};

	const handleToggleGoldenKeysEnabled = async () => {
		const next = !goldenKeysEnabled;
		setGoldenKeysEnabled(next);

		// Immediate, per-learner update (no local fallback). If the parent doesn't provide
		// a patch handler, this becomes a normal "Save"-only field.
		if (typeof onPatch !== 'function' || !learner?.id) return;
		setSavingGoldenKeysToggle(true);
		try {
			await onPatch({ golden_keys_enabled: next });
		} catch (err) {
			setGoldenKeysEnabled(!next);
			alert(err?.message || 'Failed to update Golden Keys setting');
		} finally {
			setSavingGoldenKeysToggle(false);
		}
	};

	if (!isOpen) return null;

	const overlayStyle = {
		position: 'fixed',
		top: 0,
		left: 0,
		right: 0,
		bottom: 0,
		background: 'rgba(0, 0, 0, 0.5)',
		backdropFilter: 'blur(4px)',
		display: 'flex',
		alignItems: 'center',
		justifyContent: 'center',
		zIndex: zIndexProp,
		padding: 16
	};

	const modalStyle = {
		background: '#fff',
		borderRadius: 12,
		boxShadow: '0 20px 60px rgba(0, 0, 0, 0.3)',
		maxWidth: 600,
		width: '100%',
		height: '90vh',
		display: 'flex',
		flexDirection: 'column'
	};

	const headerStyle = {
		padding: '20px 24px',
		borderBottom: '1px solid #e5e7eb',
		display: 'flex',
		justifyContent: 'space-between',
		alignItems: 'center'
	};

	const tabsStyle = {
		display: 'flex',
		gap: 4,
		padding: '12px 24px 0',
		borderBottom: '1px solid #e5e7eb',
		overflowX: 'auto',
		flexShrink: 0
	};

	const tabStyle = (active) => ({
		padding: '8px 16px',
		border: 'none',
		background: active ? '#3b82f6' : 'transparent',
		color: active ? '#fff' : '#6b7280',
		borderRadius: '8px 8px 0 0',
		cursor: 'pointer',
		fontSize: 14,
		fontWeight: active ? 600 : 400,
		transition: 'all 0.2s',
		whiteSpace: 'nowrap'
	});

	const contentStyle = {
		padding: 24,
		overflowY: 'auto',
		flex: 1,
		minHeight: 0
	};

	const footerStyle = {
		padding: '16px 24px',
		borderTop: '1px solid #e5e7eb',
		display: 'flex',
		gap: 12,
		justifyContent: 'space-between',
		alignItems: 'flex-start'
	};

	const buttonStyle = {
		padding: '10px 20px',
		border: '1px solid #3b82f6',
		borderRadius: 8,
		background: '#3b82f6',
		color: '#fff',
		fontSize: 14,
		fontWeight: 600,
		cursor: 'pointer',
		transition: 'all 0.2s'
	};

	const secondaryButtonStyle = {
		...buttonStyle,
		background: '#fff',
		color: '#6b7280',
		border: '1px solid #e5e7eb'
	};

	const labelStyle = {
		display: 'block',
		fontSize: 14,
		fontWeight: 600,
		color: '#374151',
		marginBottom: 6
	};

	const inputStyle = {
		width: '100%',
		padding: '10px 12px',
		border: '1px solid #e5e7eb',
		borderRadius: 8,
		fontSize: 14,
		outline: 'none',
		transition: 'border-color 0.2s'
	};

	const selectStyle = {
		...inputStyle,
		cursor: 'pointer'
	};

	const fieldStyle = {
		marginBottom: 20
	};

	const gridStyle = {
		display: 'grid',
		gridTemplateColumns: 'repeat(2, 1fr)',
		gap: 16
	};

	const toggleButtonStyle = (enabled) => ({
		padding: '10px 16px',
		border: `2px solid ${enabled ? '#10b981' : '#ef4444'}`,
		borderRadius: 8,
		background: enabled ? '#d1fae5' : '#fee2e2',
		color: enabled ? '#065f46' : '#991b1b',
		fontSize: 14,
		fontWeight: 600,
		cursor: 'pointer',
		transition: 'all 0.2s',
		display: 'flex',
		alignItems: 'center',
		gap: 8
	});

	const getTitle = () => {
		switch (activeTab) {
			case 'basic': return '👤 Basic Info';
			case 'targets': return '🎯 Questions per Phase';
			case 'ai-features': return '🤖 AI Features';
			case 'timers': return '⏱️ Timers';
			case 'reviews': return 'Review Settings';
			default: return 'Edit Learner';
		}
	};

	const reviewSettingBoxStyle = {
		border: '1px solid #dbeafe',
		borderRadius: 10,
		padding: 14,
		background: '#f8fbff'
	};

	return (
		<div style={overlayStyle} onClick={onClose}>
			<div style={modalStyle} onClick={(e) => e.stopPropagation()}>
				{/* Header */}
				<div style={headerStyle}>
						<div>
							<h2 style={{ margin: 0, fontSize: 20, fontWeight: 600 }}>
								{getTitle()}
							</h2>
							<p style={{ margin: '4px 0 0', fontSize: 14, color: '#6b7280' }}>
								{name || 'Configure learner settings'}
							</p>
							<p style={{ margin: '6px 0 0', fontSize: 13, color: '#4b5563', lineHeight: 1.4 }}>
								{activeTab === 'reviews' ? UPCOMING_REVIEW_SETTINGS_COPY : NEXT_LESSON_SETTINGS_COPY}
								{openedFromLesson && activeTab !== 'reviews' ? ` ${ACTIVE_LESSON_TIMER_COPY}` : ''}
							</p>
						</div>
						<button
							onClick={onClose}
							style={{
								border: 'none',
								background: 'none',
								fontSize: 24,
								cursor: 'pointer',
								color: '#6b7280',
								padding: 4
							}}
						>
							×
						</button>
					</div>

				{/* Tab bar */}
				{tabsToShow.length > 1 && (
					<div style={tabsStyle}>
						{tabsToShow.map(tab => (
							<button
								key={tab.id}
								onClick={() => setActiveTab(tab.id)}
								style={tabStyle(activeTab === tab.id)}
							>
								{tab.label}
							</button>
						))}
					</div>
				)}

					{/* Content */}
					<div style={contentStyle}>
						{activeTab === 'basic' && (
							<div>
								<div style={fieldStyle}>
									<label style={labelStyle}>Name</label>
									<input
										type="text"
										value={name}
										onChange={(e) => setName(e.target.value)}
										placeholder="Enter learner name"
										style={inputStyle}
									/>
								</div>

								<div style={gridStyle}>
									<div style={fieldStyle}>
										<label style={labelStyle}>Grade Level</label>
										<select
											value={grade}
											onChange={(e) => setGrade(e.target.value)}
											style={selectStyle}
										>
											{GRADES.map(g => (
												<option key={g} value={g}>{g}</option>
											))}
										</select>
									</div>

									<div style={fieldStyle}>
										<label style={labelStyle}>Humor Level</label>
										<select
											value={humorLevel}
											onChange={(e) => setHumorLevel(e.target.value)}
											style={selectStyle}
										>
											{HUMOR_LEVELS.map(h => (
												<option key={h} value={h}>
													{h.charAt(0).toUpperCase() + h.slice(1)}
												</option>
											))}
										</select>
									</div>
								</div>

								<div style={fieldStyle}>
									<label style={labelStyle}>Golden Keys</label>
									<select
										value={goldenKeys}
										onChange={(e) => setGoldenKeys(e.target.value)}
										style={selectStyle}
									>
										{Array.from({length: 11}, (_, i) => String(i)).map(k => (
											<option key={k} value={k}>{k}</option>
										))}
									</select>
									<p style={{ margin: '6px 0 0', fontSize: 13, color: '#6b7280' }}>
										Number of golden keys available to unlock bonus time
									</p>
								</div>

								<div style={fieldStyle}>
									<label style={labelStyle}>Golden Key Logic</label>
									<div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
										<button
											onClick={handleToggleGoldenKeysEnabled}
											disabled={savingGoldenKeysToggle || saving}
											style={{
												display: 'flex',
												alignItems: 'center',
												width: 52,
												height: 28,
												borderRadius: 14,
												border: 'none',
												padding: 2,
												cursor: (savingGoldenKeysToggle || saving) ? 'not-allowed' : 'pointer',
												background: goldenKeysEnabled ? '#3b82f6' : '#d1d5db',
												transition: 'background 0.2s',
												opacity: (savingGoldenKeysToggle || saving) ? 0.7 : 1,
												position: 'relative'
											}}
										>
											<div style={{
													width: 24,
													height: 24,
												borderRadius: '50%',
												background: '#fff',
												boxShadow: '0 2px 4px rgba(0,0,0,0.2)',
												transform: goldenKeysEnabled ? 'translateX(24px)' : 'translateX(0)',
												transition: 'transform 0.2s'
											}} />
										</button>
										<span style={{ fontSize: 14, color: '#374151', fontWeight: 500 }}>
											{goldenKeysEnabled ? 'On' : 'Off'}
										</span>
										{savingGoldenKeysToggle && (
											<span style={{ fontSize: 12, color: '#6b7280' }}>Saving...</span>
										)}
									</div>
									<p style={{ margin: '6px 0 0', fontSize: 13, color: '#6b7280' }}>
										When off, Golden Keys are hidden in lessons and sessions for this learner.
									</p>
								</div>

								<div style={fieldStyle}>
									<label style={labelStyle}>Play Portions (Phases 2-5)</label>

									{/* Master Play Timers toggle */}
									<div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 10 }}>
										<button
											onClick={handleTogglePlayTimersEnabled}
											disabled={savingPlayTimersEnabled || saving}
											style={{
												display: 'flex',
												alignItems: 'center',
												width: 52,
												height: 28,
												borderRadius: 14,
												border: 'none',
												padding: 2,
												cursor: (savingPlayTimersEnabled || saving) ? 'not-allowed' : 'pointer',
												background: playTimersEnabled ? '#3b82f6' : '#d1d5db',
												transition: 'background 0.2s',
												opacity: (savingPlayTimersEnabled || saving) ? 0.7 : 1,
											}}
										>
											<div style={{
												width: 24,
												height: 24,
												borderRadius: '50%',
												background: '#fff',
												boxShadow: '0 2px 4px rgba(0,0,0,0.2)',
												transform: playTimersEnabled ? 'translateX(24px)' : 'translateX(0)',
												transition: 'transform 0.2s'
											}} />
										</button>
										<span style={{ fontSize: 14, color: '#374151', fontWeight: 600 }}>
											Play Timers {playTimersEnabled ? 'On' : 'Off'}
										</span>
										{savingPlayTimersEnabled && (
											<span style={{ fontSize: 12, color: '#6b7280' }}>Saving...</span>
										)}
									</div>

									{/* Individual phase checkboxes — greyed when master is off */}
									<div style={{ display: 'grid', gap: 10, opacity: playTimersEnabled ? 1 : 0.45, transition: 'opacity 0.2s' }}>
										<label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14, color: '#374151', cursor: playTimersEnabled ? 'pointer' : 'not-allowed' }}>
											<input
												type="checkbox"
												checked={playExerciseEnabled}
												disabled={!playTimersEnabled || savingPlayPortions || saving}
												onChange={(e) => handleTogglePlayPortion('play_exercise_enabled', e.target.checked)}
											/>
											<span>Exercise play portion</span>
										</label>
										<label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14, color: '#374151', cursor: playTimersEnabled ? 'pointer' : 'not-allowed' }}>
											<input
												type="checkbox"
												checked={playWorksheetEnabled}
												disabled={!playTimersEnabled || savingPlayPortions || saving}
												onChange={(e) => handleTogglePlayPortion('play_worksheet_enabled', e.target.checked)}
											/>
											<span>Worksheet play portion</span>
										</label>
										<label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14, color: '#374151', cursor: playTimersEnabled ? 'pointer' : 'not-allowed' }}>
											<input
												type="checkbox"
												checked={playTestEnabled}
												disabled={!playTimersEnabled || savingPlayPortions || saving}
												onChange={(e) => handleTogglePlayPortion('play_test_enabled', e.target.checked)}
											/>
											<span>Test play portion</span>
										</label>

										{/* Play Dependent on Work toggle — greyed when master is off */}
										<div style={{
											marginTop: 6,
											paddingTop: 10,
											borderTop: '1px solid #e5e7eb',
											display: 'flex',
											alignItems: 'flex-start',
											gap: 10,
											position: 'relative'
										}}>
											<button
												onClick={playTimersEnabled ? handleTogglePlayDependentOnWork : undefined}
												disabled={!playTimersEnabled || savingPlayDependentOnWork || saving}
												style={{
													display: 'flex',
													alignItems: 'center',
													flexShrink: 0,
													width: 44,
													height: 24,
													borderRadius: 12,
													border: 'none',
													padding: 2,
													cursor: (!playTimersEnabled || savingPlayDependentOnWork || saving) ? 'not-allowed' : 'pointer',
													background: playTimersEnabled && playDependentOnWork ? '#f59e0b' : '#d1d5db',
													transition: 'background 0.2s',
													opacity: (!playTimersEnabled || savingPlayDependentOnWork || saving) ? 0.6 : 1,
												}}
											>
												<div style={{
													width: 20,
													height: 20,
													borderRadius: '50%',
													background: '#fff',
													boxShadow: '0 2px 4px rgba(0,0,0,0.2)',
													transform: (playTimersEnabled && playDependentOnWork) ? 'translateX(20px)' : 'translateX(0)',
													transition: 'transform 0.2s'
												}} />
											</button>
											<div style={{ flex: 1 }}>
												<div
													style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'default' }}
													onMouseEnter={() => setShowDependentTooltip(true)}
													onMouseLeave={() => setShowDependentTooltip(false)}
												>
													<span style={{ fontSize: 14, color: '#374151', fontWeight: 500 }}>
														Play timers dependent on work timers
													</span>
													<span style={{
														fontSize: 12,
														color: '#9ca3af',
														border: '1px solid #d1d5db',
														borderRadius: '50%',
														width: 16,
														height: 16,
														display: 'inline-flex',
														alignItems: 'center',
														justifyContent: 'center',
														cursor: 'help',
														flexShrink: 0
													}}>?</span>
												</div>
												{showDependentTooltip && (
													<div style={{
														position: 'absolute',
														left: 0,
														top: '100%',
														zIndex: 10,
														background: '#1f2937',
														color: '#f9fafb',
														fontSize: 13,
														lineHeight: 1.5,
														padding: '10px 14px',
														borderRadius: 8,
														boxShadow: '0 4px 16px rgba(0,0,0,0.3)',
														maxWidth: 320,
														marginTop: 4
													}}>
														When on, the next phase's play break depends on the current work phase. For countdown timers, the final ten minutes use increasingly urgent play-break warnings instead of ordinary pestering. Finishing late skips the next play break. For count-up timers, inactivity warnings replace facilitator-notification warnings; reaching the final warning skips the next play break. Later breaks remain available when their work phases qualify.
													</div>
												)}
												{savingPlayDependentOnWork && (
													<span style={{ fontSize: 12, color: '#6b7280' }}>Saving...</span>
												)}
											</div>
										</div>
									</div>

									<p style={{ margin: '8px 0 0', fontSize: 13, color: '#6b7280' }}>
										When Play Timers are off, Begin skips opening actions and starts work immediately for all phases.
									</p>
								</div>

								{/* Additional Actions */}
								<div style={{ 
									marginTop: 24, 
									paddingTop: 24, 
									borderTop: '1px solid #e5e7eb',
									display: 'flex',
									gap: 12,
									flexWrap: 'wrap'
								}}>
									{learner?.id && (
										<a
											href={`/facilitator/learners/${learner.id}/transcripts`}
											target="_blank"
											rel="noopener noreferrer"
											style={{
												display: 'inline-flex',
												alignItems: 'center',
												gap: 8,
												padding: '8px 16px',
												background: '#3b82f6',
												color: '#fff',
												borderRadius: 8,
												textDecoration: 'none',
												fontSize: 14,
												fontWeight: 500,
												cursor: 'pointer'
											}}
										>
											📄 View Transcripts
										</a>
									)}
									{learner?.id && onDelete && (
										<button
											onClick={() => {
												const confirmation = window.prompt(
													`Are you sure you want to delete ${name}?\n\nThis cannot be undone. Type "delete learner" to confirm:`
												);
												if (confirmation === 'delete learner') {
													onDelete(learner.id, name);
													onClose();
												} else if (confirmation !== null) {
													alert('Deletion cancelled. You must type "delete learner" exactly to confirm.');
												}
											}}
											style={{
												display: 'inline-flex',
												alignItems: 'center',
												gap: 8,
												padding: '8px 16px',
												background: '#ef4444',
												color: '#fff',
												border: 'none',
												borderRadius: 8,
												fontSize: 14,
												fontWeight: 500,
												cursor: 'pointer'
											}}
										>
											🗑️ Delete Learner
										</button>
									)}
								</div>
							</div>
						)}

						{activeTab === 'reviews' && (
							<div>
								<div style={reviewSettingBoxStyle}>
									<h3 style={{ margin: '0 0 6px', fontSize: 17, color: '#111827' }}>Review Settings</h3>
									<p style={{ margin: '0 0 16px', fontSize: 13, color: '#64748b', lineHeight: 1.45 }}>
										Choose which short review cards appear for this learner in Learn.
									</p>

									<div style={{ display: 'grid', gap: 14 }}>
										<label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: savingFollowUps ? 'wait' : 'pointer' }}>
											<input
												type="checkbox"
												checked={dailyFollowUpsEnabled}
												disabled={savingFollowUps || saving}
												onChange={(event) => patchDailyFollowUps(event.target.checked)}
												style={{ marginTop: 3 }}
											/>
											<span>
												<span style={{ display: 'block', fontSize: 14, fontWeight: 700, color: '#1f2937' }}>
													Daily Reviews
												</span>
												<span style={{ display: 'block', fontSize: 13, color: '#64748b', lineHeight: 1.35 }}>
													After all lessons for a learning day are complete, combine them into one short Daily Review.
												</span>
											</span>
										</label>

										<label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: savingFollowUps ? 'wait' : 'pointer' }}>
											<input
												type="checkbox"
												checked={weeklyReviewsEnabled}
												disabled={savingFollowUps || saving}
												onChange={(event) => patchWeeklyReviews(event.target.checked)}
												style={{ marginTop: 3 }}
											/>
											<span>
												<span style={{ display: 'block', fontSize: 14, fontWeight: 700, color: '#1f2937' }}>
													Weekly Reviews
												</span>
												<span style={{ display: 'block', fontSize: 13, color: '#64748b', lineHeight: 1.35 }}>
													Give this learner a mixed review of recent learning each week.
												</span>
											</span>
										</label>

										<div style={{ display: 'grid', gap: 6, opacity: weeklyReviewsEnabled ? 1 : 0.6 }}>
											<label htmlFor={`weekly-review-day-${learner?.id || 'learner'}`} style={labelStyle}>
												Weekly Review Day
											</label>
											<select
												id={`weekly-review-day-${learner?.id || 'learner'}`}
												value={weeklyReviewDay}
												disabled={!weeklyReviewsEnabled || savingFollowUps || saving}
												onChange={(event) => patchWeeklyReviewDay(event.target.value)}
												style={{ ...selectStyle, textTransform: 'capitalize' }}
											>
												{WEEKDAYS.map((day) => (
													<option key={day} value={day}>
														{day.charAt(0).toUpperCase() + day.slice(1)}
													</option>
												))}
											</select>
											<p style={{ margin: 0, fontSize: 12, color: '#64748b' }}>
												The selected day is preserved when Weekly Reviews are turned off.
											</p>
										</div>
									</div>

									{savingFollowUps && (
										<p style={{ margin: '14px 0 0', fontSize: 13, color: '#64748b' }} role="status">
											Saving Review Settings...
										</p>
									)}
									{followUpError && (
										<p style={{ margin: '14px 0 0', fontSize: 13, color: '#b91c1c' }} role="alert">
											{followUpError}
										</p>
									)}
								</div>
							</div>
						)}

						{activeTab === 'targets' && (
							<div>
								<p style={{ margin: '0 0 16px', fontSize: 14, color: '#6b7280' }}>
									Set the number of questions for each activity type
								</p>
								<div style={gridStyle}>
									<div style={fieldStyle}>
										<label style={labelStyle}>Exercise</label>
										<select
											value={exercise}
											onChange={(e) => setExercise(e.target.value)}
											style={selectStyle}
										>
											{TARGETS.map(t => (
												<option key={t} value={t}>{t} questions</option>
											))}
										</select>
									</div>

									<div style={fieldStyle}>
										<label style={labelStyle}>Worksheet</label>
										<select
											value={worksheet}
											onChange={(e) => setWorksheet(e.target.value)}
											style={selectStyle}
										>
											{TARGETS.map(t => (
												<option key={t} value={t}>{t} questions</option>
											))}
										</select>
									</div>

									<div style={fieldStyle}>
										<label style={labelStyle}>Test</label>
										<select
											value={test}
											onChange={(e) => setTest(e.target.value)}
											style={selectStyle}
										>
											{TARGETS.map(t => (
												<option key={t} value={t}>{t} questions</option>
											))}
										</select>
									</div>
								</div>

								{/* Mr. Slate drill settings — only shown in full learner settings, not session overlay */}
								{!visibleTabs && (
									<div style={{ marginTop: 24 }}>
										<p style={{ margin: '0 0 12px', fontSize: 14, color: '#374151', fontWeight: 700 }}>
											🤖 Mr. Slate
										</p>
										<p style={{ margin: '0 0 12px', fontSize: 13, color: '#6b7280' }}>
											Configure drill scoring and timing for Mr. Slate sessions
										</p>
										<div style={gridStyle}>
											{SLATE_SETTINGS_CONFIG.map(({ label, key, min, max, unit }) => (
												<div key={key} style={fieldStyle}>
													<label style={labelStyle}>{label}</label>
													<div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
														<input
															type="range"
															min={min}
															max={max}
															value={slateSettings[key] ?? DEFAULT_SLATE_SETTINGS[key]}
															onChange={e => setSlateSettings(s => ({ ...s, [key]: Number(e.target.value) }))}
															style={{ flex: 1, accentColor: '#6366f1', cursor: 'pointer' }}
														/>
														<span style={{ fontSize: 13, fontWeight: 700, color: '#111', minWidth: 36, textAlign: 'right' }}>
															{slateSettings[key] ?? DEFAULT_SLATE_SETTINGS[key]}{unit}
														</span>
													</div>
												</div>
											))}
										</div>
									</div>
								)}

							</div>
						)}

						{activeTab === 'ai-features' && (
							<div>
								<p style={{ margin: '0 0 16px', fontSize: 14, color: '#6b7280' }}>
									Enable or disable individual AI features for this learner
								</p>

								<div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
									<div>
										<label style={{ ...labelStyle, marginBottom: 8 }}>Ask Feature</label>
										<button
											onClick={() => setAskDisabled(!askDisabled)}
											style={toggleButtonStyle(!askDisabled)}
										>
											<span>{!askDisabled ? '✅' : '🚫'}</span>
											<span>{!askDisabled ? 'Enabled' : 'Disabled'}</span>
										</button>
										<p style={{ margin: '6px 0 0', fontSize: 13, color: '#6b7280' }}>
											Vocabulary questions during lessons
										</p>
									</div>

									<div>
										<label style={{ ...labelStyle, marginBottom: 8 }}>Poem Feature</label>
										<button
											onClick={() => setPoemDisabled(!poemDisabled)}
											style={toggleButtonStyle(!poemDisabled)}
										>
											<span>{!poemDisabled ? '✅' : '🚫'}</span>
											<span>{!poemDisabled ? 'Enabled' : 'Disabled'}</span>
										</button>
										<p style={{ margin: '6px 0 0', fontSize: 13, color: '#6b7280' }}>
											Silly poems based on lesson content
										</p>
									</div>

									<div>
										<label style={{ ...labelStyle, marginBottom: 8 }}>Story Feature</label>
										<button
											onClick={() => setStoryDisabled(!storyDisabled)}
											style={toggleButtonStyle(!storyDisabled)}
										>
											<span>{!storyDisabled ? '✅' : '🚫'}</span>
											<span>{!storyDisabled ? 'Enabled' : 'Disabled'}</span>
										</button>
										<p style={{ margin: '6px 0 0', fontSize: 13, color: '#6b7280' }}>
											Short stories related to the lesson
										</p>
									</div>

									<div>
										<label style={{ ...labelStyle, marginBottom: 8 }}>Fill-in-Fun Feature</label>
										<button
											onClick={() => setFillInFunDisabled(!fillInFunDisabled)}
											style={toggleButtonStyle(!fillInFunDisabled)}
										>
											<span>{!fillInFunDisabled ? '✅' : '🚫'}</span>
											<span>{!fillInFunDisabled ? 'Enabled' : 'Disabled'}</span>
										</button>
										<p style={{ margin: '6px 0 0', fontSize: 13, color: '#6b7280' }}>
											Mad libs style activities
										</p>
									</div>

									<div>
										<label style={{ ...labelStyle, marginBottom: 8 }}>Unskippable Voice</label>
										<button
											onClick={() => setTtsUnskippable(!ttsUnskippable)}
											style={toggleButtonStyle(ttsUnskippable)}
										>
											<span>{ttsUnskippable ? '✅' : '🚫'}</span>
											<span>{ttsUnskippable ? 'Enabled' : 'Disabled'}</span>
										</button>
										<p style={{ margin: '6px 0 0', fontSize: 13, color: '#6b7280' }}>
											Hide skip button; Next Sentence waits for Ms. Sonoma to finish
										</p>
									</div>
								</div>

							<div style={{ marginTop: 20, padding: 12, background: '#f3f4f6', borderRadius: 8 }}>
								<p style={{ margin: 0, fontSize: 13, color: '#6b7280' }}>
									💡 Learn more about <a href="/about#ai-features" target="_blank" style={{ color: '#3b82f6', fontWeight: 600 }}>AI features</a>
								</p>
							</div>
							</div>
						)}

						{activeTab === 'timers' && (
							<div>
								<WorkTimerStyleSettings teacher="sonoma" value={sonomaWorkTimerSettings} onChange={setSonomaWorkTimerSettings} />
								<div style={{ marginBottom: 16, padding: 12, border: '1px solid #d1d5db', borderRadius: 8 }}>
									<label htmlFor="sonoma-paper-writing-min" style={{ display: 'block', fontWeight: 700, color: '#374151', marginBottom: 6 }}>Paper writing time per Worksheet/Test question (minutes)</label>
									<input id="sonoma-paper-writing-min" type="number" min="0" max="30" step="1"
										value={sonomaPaperWritingMinutes} onChange={(event) => setSonomaPaperWritingMinutes(event.target.value)}
										style={{ width: 90, border: '1px solid #9ca3af', borderRadius: 6, padding: '8px 10px', background: '#fff', color: '#111827' }} />
									<p style={{ fontSize: 12, color: '#4b5563', marginTop: 6, marginBottom: 0 }}>Default 2 minutes. Ms. Sonoma waits for Next after each answer; reminders only begin after this extra writing time. Set 0 to start reminders normally.</p>
								</div>
						{/* Info note with explanation */}
						<div style={{
							background: '#eff6ff',
							border: '1px solid #bfdbfe',
							borderRadius: 8,
							padding: 12,
							marginBottom: 16
						}}>
							<div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginBottom: 8 }}>
								<h4 style={{ fontSize: 14, fontWeight: 700, color: '#1e40af', margin: 0 }}>
									Phase Timers Explained
								</h4>
								<InlineExplainer
									helpKey="phase-timers-details"
									title="About Phase Timers"

								>
									<p><strong>Play Timer:</strong> Time for games and warm-up activities at the start of each phase. The learner can explore and have fun before focusing on lesson work.</p>
									<p className="mt-2"><strong>Work Timer:</strong> Time for actual lesson tasks (questions, exercises, etc). When this expires, a 30-second countdown begins before moving to the next phase.</p>
									<p className="mt-2 text-xs">Timers create structure and help learners manage their time during lessons.</p>
								</InlineExplainer>
							</div>
							<p style={{ fontSize: 12, color: '#1e40af', margin: 0, lineHeight: 1.4 }}>
								Each lesson phase has two timers: <strong>Play</strong> (games before work) and <strong>Work</strong> (actual tasks). 
								Click phase names for details.
							</p>
						</div>						{/* Phase timers */}
						{['discussion', 'exercise', 'worksheet', 'test'].map((phase) => (
							<div key={phase} style={{ marginBottom: 12 }}>
								{/* Phase header with tooltip */}
								<div style={{ position: 'relative', marginBottom: 6 }}>
											<div
												style={{
													fontSize: 16,
													fontWeight: 700,
													color: '#374151',
													cursor: 'help',
													display: 'inline-block',
													borderBottom: '1px dotted #9ca3af',
													userSelect: 'none'
												}}
												onMouseEnter={() => handleTooltipHover(`phase-${phase}`, true)}
												onMouseLeave={() => handleTooltipHover(`phase-${phase}`, false)}
												onClick={() => handleTooltipClick(`phase-${phase}`)}
											>
												{PHASE_DISPLAY_NAMES[phase]}
											</div>

											{/* Tooltip */}
											{showTooltip(`phase-${phase}`) && (
												<div style={{
													position: 'absolute',
													top: '100%',
													left: 0,
													marginTop: 6,
													background: '#1f2937',
													color: '#fff',
													padding: '8px 12px',
													borderRadius: 6,
													fontSize: 12,
													lineHeight: 1.4,
													boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
													zIndex: 10,
													maxWidth: 280,
													whiteSpace: 'normal'
												}}>
													<strong>Play:</strong> Time from "Begin {PHASE_DISPLAY_NAMES[phase]}" to "Go" button (games/exploration).
													<br />
													<strong>Work:</strong> Time from "Go" to next phase (actual lesson work).
												</div>
											)}
										</div>

										{/* Timer dials side-by-side */}
										<div style={{ 
											display: 'grid', 
											gridTemplateColumns: '1fr 1fr', 
											gap: 12 
										}}>
											{/* Play timer */}
											<div>
												<label style={{
													display: 'block',
													fontSize: 13,
													fontWeight: 600,
													color: '#059669',
													marginBottom: 6,
													cursor: 'help',
													position: 'relative'
												}}
													onMouseEnter={() => handleTooltipHover(`${phase}-play`, true)}
													onMouseLeave={() => handleTooltipHover(`${phase}-play`, false)}
													onClick={() => handleTooltipClick(`${phase}-play`)}
												>
													{TIMER_TYPE_EMOJI.play} {TIMER_TYPE_NAMES.play}
													
													{/* Play tooltip */}
													{showTooltip(`${phase}-play`) && (
														<div style={{
															position: 'absolute',
															top: '100%',
															left: 0,
															marginTop: 4,
															background: '#1f2937',
															color: '#fff',
															padding: '6px 10px',
															borderRadius: 6,
															fontSize: 11,
															lineHeight: 1.3,
															boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
															zIndex: 10,
															whiteSpace: 'nowrap'
														}}>
															Time for games before work starts
														</div>
													)}
												</label>
												<input
													type="number"
													min="1"
													max="60"
													value={phaseTimers[`${phase}_play_min`]}
													onChange={(e) => handleTimerChange(phase, 'play', e.target.value)}
													style={{
														width: '100%',
														padding: '8px 10px',
												border: '2px solid #d1d5db',
												borderRadius: 6,
												fontSize: 16,
														fontWeight: 700,
														textAlign: 'center',
														color: '#059669',
														background: '#fff'
													}}
											/>
											<div style={{ 
												fontSize: 10, 
												color: '#6b7280', 
												marginTop: 2, 
												textAlign: 'center' 
											}}>
												minutes
											</div>
										</div>

										{/* Work timer */}
											<div>
												<label style={{
													display: 'block',
													fontSize: 13,
													fontWeight: 600,
													color: '#2563eb',
													marginBottom: 6,
													cursor: 'help',
													position: 'relative'
												}}
													onMouseEnter={() => handleTooltipHover(`${phase}-work`, true)}
													onMouseLeave={() => handleTooltipHover(`${phase}-work`, false)}
													onClick={() => handleTooltipClick(`${phase}-work`)}
												>
													{TIMER_TYPE_EMOJI.work} {TIMER_TYPE_NAMES.work}
													
													{/* Work tooltip */}
													{showTooltip(`${phase}-work`) && (
														<div style={{
															position: 'absolute',
															top: '100%',
															left: 0,
															marginTop: 4,
															background: '#1f2937',
															color: '#fff',
															padding: '6px 10px',
															borderRadius: 6,
															fontSize: 11,
															lineHeight: 1.3,
															boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
															zIndex: 10,
															whiteSpace: 'nowrap'
														}}>
															Actual lesson work time
														</div>
													)}
												</label>
												<input
													type="number"
													min="1"
													max="60"
													value={phaseTimers[`${phase}_work_min`]}
													onChange={(e) => handleTimerChange(phase, 'work', e.target.value)}
												style={{
													width: '100%',
													padding: '8px 10px',
													border: '2px solid #d1d5db',
													borderRadius: 6,
													fontSize: 16,
													fontWeight: 700,
													textAlign: 'center',
													color: '#2563eb',
													background: '#fff'
												}}
											/>
											<div style={{ 
												fontSize: 10, 
												color: '#6b7280', 
												marginTop: 2, 
												textAlign: 'center'
												}}>
													minutes
												</div>
											</div>
										</div>
									</div>
								))}

							{!openedFromLesson && <>
								<WorkTimerStyleSettings teacher="webb" value={webbTimerSettings} onChange={setWebbTimerSettings} />
								<WebbTimerSettings value={webbTimerSettings} onChange={setWebbTimerSettings} />
							</>}

							{/* Golden Key Bonus */}
							<div style={{
								borderTop: '2px solid #e5e7eb',
								paddingTop: 12,
								marginTop: 4
							}}>
								<div style={{ position: 'relative', marginBottom: 6 }}>
										<div
											style={{
												fontSize: 16,
												fontWeight: 700,
												color: '#b45309',
												cursor: 'help',
												display: 'inline-block',
												borderBottom: '1px dotted #9ca3af',
												userSelect: 'none'
											}}
											onMouseEnter={() => handleTooltipHover('golden-key', true)}
											onMouseLeave={() => handleTooltipHover('golden-key', false)}
											onClick={() => handleTooltipClick('golden-key')}
										>
											⚡ Golden Key Bonus
										</div>

										{/* Golden key tooltip */}
										{showTooltip('golden-key') && (
											<div style={{
												position: 'absolute',
												top: '100%',
												left: 0,
												marginTop: 6,
												background: '#1f2937',
												color: '#fff',
												padding: '8px 12px',
												borderRadius: 6,
												fontSize: 12,
												lineHeight: 1.4,
												boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
												zIndex: 10,
												maxWidth: 280,
												whiteSpace: 'normal'
											}}>
												Extra time added to <strong>all play timers</strong> when golden key is earned (completing 4/5 work phases) or applied by facilitator.
											</div>
										)}
									</div>

									<div style={{ maxWidth: 240 }}>
									<input
										type="number"
										min="1"
										max="60"
										value={phaseTimers.golden_key_bonus_min}
										onChange={(e) => handleGoldenKeyChange(e.target.value)}
										style={{
											width: '100%',
											padding: '8px 10px',
											border: '2px solid #d1d5db',
											borderRadius: 6,
											fontSize: 16,
											fontWeight: 700,
											textAlign: 'center',
											color: '#b45309',
											background: '#fffbeb'
										}}
									/>
										<div style={{ 
											fontSize: 10, 
											color: '#6b7280', 
											marginTop: 2, 
											textAlign: 'center'
										}}>
											bonus minutes per phase
										</div>
									</div>
								</div>
							</div>
						)}
					</div>

					{/* Footer */}
					<div style={footerStyle}>
						{/* Help Section in Footer */}
						{(activeTab === 'targets' || activeTab === 'ai-features' || activeTab === 'timers') && (
							<div style={{ flex: 1, position: 'relative' }}>
								<button
									onClick={() => setShowHelp(!showHelp)}
									style={{
										display: 'flex',
										alignItems: 'center',
										gap: 6,
										background: 'none',
										border: 'none',
										cursor: 'pointer',
										color: '#3b82f6',
										fontSize: 14,
										fontWeight: 500
									}}
								>
									❓ {showHelp ? 'Hide' : 'Show'} Help
								</button>
								{showHelp && (
									<div style={{
										position: 'absolute',
										bottom: '100%',
										left: 0,
										marginBottom: 8,
										padding: 12,
										background: '#f9fafb',
										borderRadius: 6,
										border: '1px solid #e5e7eb',
										fontSize: 14,
										color: '#374151',
										lineHeight: 1.5,
										minWidth: 300,
										maxWidth: 400,
										boxShadow: '0 -2px 8px rgba(0,0,0,0.1)'
									}}>
										{activeTab === 'targets' && (
											<>
												<p><strong>Questions per Phase</strong></p>
												<p style={{ marginTop: 8 }}>Set how many questions appear in each lesson phase (Exercise, Worksheet, Test).</p>
												<p style={{ marginTop: 8, fontSize: 12, color: '#6b7280' }}>Higher numbers = more practice, longer lessons.</p>
											</>
										)}
										{activeTab === 'ai-features' && (
											<>
												<p><strong>AI Features</strong></p>
												<p style={{ marginTop: 8 }}>Control which AI-powered activities are available: Ask (custom questions), Poem generation, Story mode, and Fill-in-Fun games.</p>
												<p style={{ marginTop: 8, fontSize: 12, color: '#6b7280' }}>Disable features you don&apos;t want learners to access during lessons.</p>
											</>
										)}
										{activeTab === 'timers' && (
											<>
												<p><strong>Phase Timers</strong></p>
												<p style={{ marginTop: 8 }}>Set Play time (games/exploration) and Work time (lesson tasks) for each of the 5 lesson phases.</p>
												<p style={{ marginTop: 8, fontSize: 12, color: '#6b7280' }}>Timers help learners manage time and stay focused.</p>
											</>
										)}
									</div>
								)}
							</div>
						)}
						<div style={{ display: 'flex', gap: '8px' }}>
							<button
								onClick={onClose}
								style={secondaryButtonStyle}
								disabled={saving || savingFollowUps}
							>
								Cancel
							</button>
							<button
								onClick={activeTab === 'reviews' ? onClose : handleSave}
								style={buttonStyle}
								disabled={saving || savingFollowUps}
							>
								{activeTab === 'reviews' ? 'Done' : (saving ? 'Saving…' : 'Save for next lesson')}
							</button>
						</div>
					</div>
				</div>
			</div>
	);
}
