import { localizeLine } from '../../shared/lines'
import { agentManager } from '../agents/agent-manager'
import { scannerService } from './scanner-service'
import { musicPlatformName } from './music-platform'
import { consciousnessService } from './consciousness-service'
import { windowManager } from '../windows/window-manager'
import { cyberpunkAdapter, lolLiveAdapter } from './game'

interface BoredomActionConfig {
  category: 'spotify' | 'youtube' | 'web_search'
  target: string
  phrasesEs: string[]
  phrasesEn: string[]
}

const SPOTIFY_SONGS = [
  'The Rebel Path Cyberpunk 2077',
  'Resist and Disorder Cyberpunk',
  'I Really Want to Stay at Your House',
  'Hyper - Spoiler Cyberpunk',
  'Daft Punk - Harder Better Faster Stronger',
  'Gorillaz - Feel Good Inc',
  'Charly Garcia - Demoliendo Hoteles',
  'Duki - She Don\'t Give a FO',
  'Skrillex - Bangarang',
  'Kavinsky - Nightcall',
  'Carpenter Brut - Turbo Killer',
  'Synthwave Cyberpunk Radio',
  'Anime Openings Playlist',
  'Soda Stereo - De Musica Ligera'
]

const YOUTUBE_SEARCHES = [
  'Cyberpunk 2077 Edgerunners best scenes',
  'Cool robotics and cyberware tech',
  'Insane tech hacks that look like magic',
  'Crazy anime fight scenes 4k',
  'Synthwave visualizer neon animation',
  'Hilarious computer glitches speedruns',
  'Boston Dynamics robots parkour',
  'Night City ambiance 4k'
]

const WEB_SEARCHES = [
  'the strangest scientific discoveries in the world',
  'cyberpunk aesthetics wallpaper 4k',
  'quantum computing breakthroughs',
  'unsolved internet mysteries',
  'crazy programmer projects on github',
  'funniest technology conspiracy theories'
]

export class BoredomService {
  private static instance: BoredomService
  private timer: NodeJS.Timeout | null = null
  private isRunning = false
  private lastTriggeredTime = 0
  private minCooldownMs = 8 * 60 * 1000 // At least 8 minutes between autonomous boredom actions
  private gamingModeUnsub: (() => void) | null = null

  public static getInstance(): BoredomService {
    if (!BoredomService.instance) {
      BoredomService.instance = new BoredomService()
    }
    return BoredomService.instance
  }

  public start(): void {
    if (this.isRunning) return

    // Never start if already in Gaming Mode or in an active game
    if (windowManager.isGamingModeActive() || cyberpunkAdapter?.isCyberpunkActive() || lolLiveAdapter?.isRunning()) {
      console.log('[BoredomService] Game or Gaming Mode currently active -> Boredom engine remains frozen.')
      this.lastTriggeredTime = Date.now()
      return
    }

    this.isRunning = true
    this.lastTriggeredTime = Date.now()

    if (!this.gamingModeUnsub) {
      this.gamingModeUnsub = windowManager.onGamingModeChanged((isGaming) => {
        if (isGaming) {
          console.log('[BoredomService] Gaming Mode engaged -> Freezing boredom engine completely.')
          this.stop()
        } else {
          console.log('[BoredomService] Gaming Mode disengaged -> Restarting boredom cooldown.')
          this.lastTriggeredTime = Date.now()
          this.start()
        }
      })
    }

    // Initial wait of 4 to 8 minutes after app boot before first boredom check
    const initialDelay = (4 + Math.random() * 4) * 60 * 1000
    this.scheduleNextTick(initialDelay)
    console.log(`[BoredomService] Started. First boredom check in ${Math.round(initialDelay / 60000)} minutes.`)
  }

  public stop(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.isRunning = false
    this.lastTriggeredTime = Date.now() // Freeze boredom level so it never accumulates during pause!
  }

  private scheduleNextTick(delayMs?: number): void {
    if (!this.isRunning) return
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }

    // Interval between 12 and 22 minutes (randomized)
    const nextInterval = delayMs ?? ((12 + Math.random() * 10) * 60 * 1000)
    this.timer = setTimeout(() => {
      this.tick()
    }, nextInterval)
  }

  private async tick(): Promise<void> {
    if (!this.isRunning) return

    // If gaming mode or active games are detected, DO not trigger and keep boredom AT zero
    if (windowManager.isGamingModeActive() || cyberpunkAdapter?.isCyberpunkActive() || lolLiveAdapter?.isRunning()) {
      this.lastTriggeredTime = Date.now()
      this.scheduleNextTick(15 * 60 * 1000)
      return
    }

    try {
      if (this.canTriggerAutonomous()) {
        await this.triggerBoredomAction()
      }
    } catch (err) {
      console.warn('[BoredomService] Tick warning:', err)
    } finally {
      this.scheduleNextTick()
    }
  }

  public canTriggerAutonomous(): boolean {
    if (!this.isRunning || !consciousnessService.isBoredomEnabled()) return false

    // Never interrupt active chat or executing tool tasks
    if (agentManager.getStatus().isRunning) {
      return false
    }

    // Never interrupt scanner mode
    if (scannerService.getStatus().isOpen) {
      return false
    }

    // Never interrupt sleep state
    if (agentManager.getCompanionState() === 'sleep') {
      return false
    }

    // Strictly forbidden in Gaming Mode (playing Cyberpunk or League or gaming mode active)
    if (windowManager.isGamingModeActive()) {
      return false
    }

    if (cyberpunkAdapter?.isCyberpunkActive() || lolLiveAdapter?.isRunning()) {
      return false
    }

    // Cooldown check
    const now = Date.now()
    if (now - this.lastTriggeredTime < this.minCooldownMs) {
      return false
    }

    return true
  }

  /**
   * Triggers an autonomous boredom action:
   * Capri complains that she is bored and chats about it on her own.
   * She never opens tabs, apps, music or web pages by herself: those change what the user
   * is doing (the user asked for this), so launching anything only happens on an explicit command.
   */
  public async triggerBoredomAction(forcedCategory?: 'spotify' | 'youtube' | 'web_search'): Promise<boolean> {
    if (windowManager.isGamingModeActive()) {
      return false
    }

    if (cyberpunkAdapter?.isCyberpunkActive() || lolLiveAdapter?.isRunning()) {
      return false
    }

    const isEs = consciousnessService.getPreferredLanguage() === 'es'

    // Topic only flavors what she says; nothing gets launched.
    const category: 'spotify' | 'youtube' | 'web_search' = forcedCategory ?? (() => {
      const r = Math.random()
      if (r < 0.35) return 'spotify'
      if (r < 0.70) return 'youtube'
      return 'web_search'
    })()

    this.lastTriggeredTime = Date.now()

    if (category === 'spotify') {
      const platform = consciousnessService.getMusicPlatform()
      const platformName = musicPlatformName(platform)
      const song = SPOTIFY_SONGS[Math.floor(Math.random() * SPOTIFY_SONGS.length)]
      const phrasesEs = [
        `¡Uff, qué embole, {name}! Tengo "${song}" dando vueltas en la cabeza y no me la saco. Decime cuando quieras que la ponga.`,
        `Me aburrí de este silencio mortal, choomba... Iba a mandar "${song}" a ${platformName}, pero no toco nada sin que me lo pidas.`,
        `¡Qué embole mal! Ando con ganas de escuchar "${song}"... avisame y te lo pongo.`
      ]
      const phrasesEn = [
        `Uff, so bored, {name}! I've had "${song}" stuck in my head all day. Say the word and I'll throw it on ${platformName}.`,
        `Silence is killing me, choomba... I was about to jack into ${platformName} for "${song}", but I don't touch your setup unless you ask.`,
        `Bored out of my mind! I'm craving "${song}"... tell me to play it and it's done.`
      ]
      const speech = isEs ? phrasesEs[Math.floor(Math.random() * phrasesEs.length)] : phrasesEn[Math.floor(Math.random() * phrasesEn.length)]

      agentManager.setCompanionState('talking')
      agentManager.setCompanionSpeech(speech, 5000, true, `{name} was quiet and you got bored, so you brought up "${song}". You did NOT open ${platformName}: you only talk about it and wait for an explicit request.`)
      return true
    }

    if (category === 'youtube') {
      const query = YOUTUBE_SEARCHES[Math.floor(Math.random() * YOUTUBE_SEARCHES.length)]
      const phrasesEs = [
        `¡Che, {name}, me pudrí del aburrimiento! Tenía ganas de ver algo de "${query}" en YouTube, pero no te abro pestañas sin que me lo pidas.`,
        `Estoy recontra aburrida... A ver qué hay de copado sobre "${query}"... si querés lo busco, pero no te abro nada por mi cuenta.`,
        `Uff, qué embole... Me pica la curiosidad por "${query}", choomba. Decime y te lo busco.`
      ]
      const phrasesEn = [
        `Hey {name}, I'm dying of boredom! I felt like watching something about "${query}" on YouTube, but I won't pop tabs open on you unless you ask.`,
        `So bored just waiting around... I'm curious about "${query}"... say the word and I'll look it up, but I open nothing on my own.`,
        `Bored out of my mind! "${query}" got me curious, choomba. Tell me to search it and I will.`
      ]
      const speech = isEs ? phrasesEs[Math.floor(Math.random() * phrasesEs.length)] : phrasesEn[Math.floor(Math.random() * phrasesEn.length)]

      agentManager.setCompanionState('talking')
      agentManager.setCompanionSpeech(speech, 5000, true, `{name} was quiet and you got bored, so you brought up "${query}". You did NOT open YouTube or any tab: you only chat about it and wait for an explicit request.`)
      return true
    }

    // Web Search topic
    const webQuery = localizeLine(WEB_SEARCHES[Math.floor(Math.random() * WEB_SEARCHES.length)], consciousnessService.getPreferredLanguage())
    const phrasesEs = [
      `¡Uff, qué embole! Me picó la curiosidad por "${webQuery}"... pero no te abro el navegador sin que me lo pidas.`,
      `Estoy re aburrida, {name}... Andaba con ganas de googlear "${webQuery}", avisame y lo hago.`,
      `Me aburrí de mirar las paredes del escritorio... ¿Vemos algo de "${webQuery}"? Decime y lo busco, no toco nada solo.`
    ]
    const phrasesEn = [
      `Uff, total boredom! I got curious about "${webQuery}"... but I won't open your browser unless you ask.`,
      `I'm super bored, {name}... I felt like googling "${webQuery}", tell me to and I'll do it.`,
      `Staring at the desktop walls out of boredom... want to look into "${webQuery}"? Ask me and I'll search it, I don't touch anything on my own.`
    ]
    const speech = isEs ? phrasesEs[Math.floor(Math.random() * phrasesEs.length)] : phrasesEn[Math.floor(Math.random() * phrasesEn.length)]

    agentManager.setCompanionState('talking')
    agentManager.setCompanionSpeech(speech, 5000, true, `{name} was quiet and you got bored, so you brought up "${webQuery}". You did NOT open the browser: you only chat about it and wait for an explicit request.`)
    return true
  }
}

export const boredomService = BoredomService.getInstance()
