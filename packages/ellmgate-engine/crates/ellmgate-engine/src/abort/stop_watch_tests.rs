use super::super::{clear, link_child, register, steer, trigger};
use super::{StopWatch, watching};

#[test]
fn stopping_a_session_stops_what_waits_on_it() {
    let parent = "watch-stop-parent";
    let _turn = register(parent);
    let watch = StopWatch::on(parent);
    assert!(!watch.is_stopped());
    trigger(parent);
    assert!(watch.is_stopped());
    clear(parent);
}

#[test]
fn the_stop_outlives_the_cleared_turn() {
    let parent = "watch-cleared-parent";
    let _turn = register(parent);
    let watch = StopWatch::on(parent);
    trigger(parent);
    clear(parent);
    assert!(watch.is_stopped(), "a cleared turn keeps its stop");
}

#[test]
fn a_steer_is_not_a_stop() {
    let parent = "watch-steer-parent";
    let _turn = register(parent);
    let watch = StopWatch::on(parent);
    steer(parent);
    assert!(!watch.is_stopped());
    clear(parent);
}

#[test]
fn a_watch_made_after_the_stop_starts_stopped() {
    let parent = "watch-late-parent";
    let _turn = register(parent);
    trigger(parent);
    let watch = StopWatch::on(parent);
    assert!(watch.is_stopped());
    clear(parent);
}

#[test]
fn a_watch_made_on_an_idle_session_is_running() {
    let parent = "watch-idle-parent";
    clear(parent);
    let watch = StopWatch::on(parent);
    assert!(!watch.is_stopped());
}

#[test]
fn stopping_an_ancestor_reaches_a_watch_on_its_descendant() {
    let root = "watch-cascade-root";
    let child = "watch-cascade-child";
    let _turn = register(root);
    link_child(root, child);
    let watch = StopWatch::on(child);
    trigger(root);
    assert!(watch.is_stopped());
    clear(child);
    clear(root);
}

#[test]
fn a_dropped_watch_is_forgotten() {
    let parent = "watch-dropped-parent";
    let watch = StopWatch::on(parent);
    assert_eq!(watching(parent), 1);
    drop(watch);
    assert_eq!(watching(parent), 0);
}

#[test]
fn a_stop_racing_the_watch_is_never_lost() {
    let parent = "watch-race-parent";
    for _ in 0..300 {
        let _turn = register(parent);
        let stopper = std::thread::spawn(move || trigger(parent));
        let watch = StopWatch::on(parent);
        stopper.join().unwrap_or_else(|_| panic!("the stop ran"));
        assert!(
            watch.is_stopped(),
            "a stop that finished before the check must be seen"
        );
        clear(parent);
    }
}
