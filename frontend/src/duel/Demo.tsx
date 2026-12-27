import './duel.css'
import tpl from './template.html?raw'
import { Component as Game } from './engine.js'

Game.template = tpl

export default function DuelDemo() {
  return <div className="dcg"><Game /></div>
}
